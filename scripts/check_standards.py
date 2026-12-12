#!/usr/bin/env python3
"""应用开发标准自检：前端 / 严格 TS / SEO / 后端与数据库 / 密钥安全 / 多 Agent 台账。

跨平台：macOS / Linux 用 python3，Windows 用 python（或 py -3）；
脚本自身不依赖 bash 语法，输出强制 UTF-8，中文 GBK 源文件可读。

用法：
    check_standards.py <项目根目录>
    check_standards.py <项目根目录> --multi-agent        # 多 Agent 项目，台账缺失视为 FAIL
    check_standards.py <项目根目录> --target miniprogram # 小程序：只查密钥安全与台账
    check_standards.py <项目根目录> --report out.md       # 生成可归档的交付验收报告
    check_standards.py <项目根目录> --json               # 机器可读输出

状态语义：
    PASS 通过 / FAIL 阻断交付（修完再交） / WARN 建议整改（需登记台账技术债）
"""

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
from datetime import datetime

# Windows 管道/重定向下默认用系统 locale（中文 Windows 为 cp936），中文输出会乱码甚至报错；
# 强制 UTF-8（Python 3.7+），老版本或异常环境静默跳过。
if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

PASS, FAIL, WARN = "PASS", "FAIL", "WARN"

SOURCE_EXT = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}
JSX_EXT = {".tsx", ".jsx"}
SKIP_DIRS = {
    "node_modules", ".next", "dist", "build", "out", ".output", ".git",
    "coverage", ".turbo", ".cache", ".vercel", ".venv", "venv",
    "__pycache__", ".pytest_cache", ".idea", ".vscode",
}

# 本地数据库依赖：Next.js 全栈标准下禁止
LOCAL_DB_PACKAGES = {
    "better-sqlite3", "sqlite3", "sql.js", "lowdb", "nedb", "nedb-promises",
}
# 云端数据库 / ORM 依赖（Neon 为统一选型，Supabase 仅存量例外）
CLOUD_DB_PACKAGES = {
    "@supabase/supabase-js", "drizzle-orm", "@neondatabase/serverless",
    "pg", "postgres", "prisma", "@prisma/client",
}
NEON_DRIVER = "@neondatabase/serverless"
# 独立后端框架：Next.js 前后端一体标准下 express 系一律阻断，Hono 属文档登记的 Edge 例外
SEPARATE_BACKEND_FAIL = {"express", "fastify", "koa", "@nestjs/core"}
SEPARATE_BACKEND_WARN = {"hono"}

# 硬编码密钥模式（真实值特征）
SECRET_PATTERNS = [
    (r"sk-[A-Za-z0-9]{16,}", "OpenAI 风格密钥"),
    (r"postgres(?:ql)?://[^\s'\"]+:[^\s'\"]+@", "数据库连接串含密码"),
    (r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", "JWT 风格 token"),
    (r"ghp_[A-Za-z0-9]{20,}", "GitHub token"),
    (r"AKIA[A-Z0-9]{16}", "AWS access key"),
    (r"sk_live_[A-Za-z0-9]{10,}", "Stripe live key"),
]
# .env 模板文件只扫高置信度模式，避免 postgres://user:pass@host 之类的官方占位写法误报
ENV_TEMPLATE_NAMES = {".env.example", ".env.sample", ".env.template"}
TEMPLATE_SCAN_PATTERNS = [
    (r"sk-[A-Za-z0-9]{16,}", "OpenAI 风格密钥"),
    (r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", "JWT 风格 token"),
    (r"ghp_[A-Za-z0-9]{20,}", "GitHub token"),
    (r"AKIA[A-Z0-9]{16}", "AWS access key"),
    (r"sk_live_[A-Za-z0-9]{10,}", "Stripe live key"),
]

# `any` 只在类型位置判定：`: any` / `as any` / `<any>` / `, any` / `= any` / `[any]`
# 这样 JSX 文案里的英文单词 any（"any questions?"）不会误报。
ANY_PATTERNS = [
    r":\s*any\b",
    r"\bas\s+any\b",
    r"<\s*any\s*[>,)\]]",
    r",\s*any\b",
    r"=\s*any\b",
    r"\[\s*any\s*\]",
]

ENV_DOT_RE = re.compile(r"process\.env\.([A-Za-z_][A-Za-z0-9_]*)")
ENV_BRACKET_RE = re.compile(r"process\.env\[\s*['\"]([A-Za-z_][A-Za-z0-9_]*)['\"]\s*\]")
SECRET_NAME_RE = re.compile(r"(SECRET|API_KEY|TOKEN|PASSWORD|PRIVATE|DATABASE_URL|SERVICE_ROLE|_KEY$)")
VERSION_LITERAL_RE = re.compile(
    r"\b([A-Za-z_$][\w$]*(?:VERSION|Version|version))\s*[:=]\s*['\"](\d+(?:\.\d+)+)['\"]")

# 平台/运行时注入的变量，不属于项目配置，不要求写进 .env.example
PLATFORM_ENV = {
    "NODE_ENV", "PORT", "HOST", "HOSTNAME", "CI", "TZ", "PATH", "HOME",
    "NEXT_RUNTIME", "NEXT_PHASE", "VERCEL", "VERCEL_ENV", "VERCEL_URL",
    "VERCEL_GIT_COMMIT_SHA", "ANALYZE", "NODE_OPTIONS",
}

COMPONENT_MAX_LINES = 200


def read_text(path):
    """跨平台读文本：UTF-8（含 BOM）优先，GBK 回退（中文 Windows 项目常见），失败返回空串。"""
    try:
        return path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError:
        try:
            return path.read_text(encoding="gbk")
        except (OSError, UnicodeDecodeError):
            return ""
    except OSError:
        return ""


def strip_comments(text):
    """去掉 // 与 /* */ 注释，但保留字符串内容与 URL 协议。

    朴素正则会把 `const url = "https://x.com";` 之后整行当注释删掉，导致同行代码漏检；
    这里用状态机区分字符串 / 注释，并对 `://` 做协议保护。
    """
    out = []
    i, n = 0, len(text)
    quote = None
    while i < n:
        ch = text[i]
        if quote:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in ("'", '"', "`"):
            quote = ch
            out.append(ch)
            i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            prev = text[i - 1] if i else ""
            nxt = text[i + 2] if i + 2 < n else ""
            if prev == ":" or nxt == "/":      # https:// 之类的协议，不是注释
                out.append(ch)
                i += 1
                continue
            j = text.find("\n", i)
            i = n if j == -1 else j
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            j = text.find("*/", i + 2)
            end = n if j == -1 else j + 2
            out.append("\n" * text.count("\n", i, end))
            i = end
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def iter_source_files(root, exts=SOURCE_EXT):
    """遍历源码文件：用 os.walk 剪枝，避免 rglob 把 node_modules 读进来再丢弃。"""
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if os.path.splitext(name)[1] in exts:
                found.append(pathlib.Path(dirpath) / name)
    return found


def env_file_ignored(name, gi_lines):
    """按 .gitignore 语义（含 ! 反选、后行优先）判定某个 .env* 文件是否被忽略。"""
    import fnmatch
    for line in reversed(gi_lines):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        negated = line.startswith("!")
        pattern = line[1:] if negated else line
        if fnmatch.fnmatch(name, pattern):
            return not negated
    return False


def check_gitignore_env(root, gi):
    """检查 .gitignore 是否覆盖磁盘上全部 .env* 变体并保留 example。"""
    keeps_example = "!.env.example" in gi or "!.env.sample" in gi
    env_files_on_disk = [p.name for p in root.glob(".env*")
                         if p.is_file() and p.name not in ENV_TEMPLATE_NAMES]
    gi_lines = gi.splitlines()
    uncovered = [n for n in env_files_on_disk if not env_file_ignored(n, gi_lines)]
    if uncovered:
        return False, "以下 .env 文件未被忽略: " + ", ".join(sorted(uncovered)) \
            + "（需加 .env.* 通配，防止 .env.production 等被提交）"
    if not env_files_on_disk:
        wildcard = any(line.strip() in (".env.*", ".env*") for line in gi_lines)
        if not keeps_example:
            return False, "需保留 !.env.example（键名模板入 Git）"
        if not wildcard:
            return True, "现有 .env 文件均已忽略；建议改用 .env.* 通配覆盖未来变体"
        return True, "已覆盖 .env 全部变体且保留 example"
    return True, "磁盘上全部 .env* 文件均被忽略且保留 example"


def env_refs(text):
    """收集代码中引用的环境变量名（点号与方括号两种写法）。"""
    return set(ENV_DOT_RE.findall(text)) | set(ENV_BRACKET_RE.findall(text))


def is_secret_env(name):
    """判断某个环境变量是否属于密钥类；NEXT_PUBLIC_ 前缀视为公开变量。"""
    if name.startswith("NEXT_PUBLIC_"):
        return False
    return bool(SECRET_NAME_RE.search(name))


def is_client_component(text):
    """只看文件头部 5 行非空内容是否声明 'use client'（兼容分号与双引号写法）。"""
    head = [ln.strip() for ln in text.splitlines() if ln.strip()][:5]
    return any(ln.strip("'\"; ") == "use client" for ln in head)


def exported_functions_missing_jsdoc(text):
    """返回缺少 JSDoc 的导出函数名列表（只认函数声明与箭头函数）。"""
    names = []
    patterns = [
        re.compile(r"^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)", re.M),
        re.compile(r"^export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*"
                   r"(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>", re.M),
    ]
    for pattern in patterns:
        for match in pattern.finditer(text):
            start = match.start()
            head = text[max(0, start - 300):start]
            if "*/" not in head:
                names.append(match.group(1))
    return names


def check(root, multi_agent=False, target="web"):
    results = []

    def add(name, status, detail=""):
        results.append((name, status, detail))

    pkg = root / "package.json"
    deps = {}
    pkg_version = ""
    if pkg.is_file():
        try:
            data = json.loads(read_text(pkg))
            deps = {**data.get("dependencies", {}), **data.get("devDependencies", {})}
            pkg_version = str(data.get("version", ""))
        except json.JSONDecodeError:
            pass

    sources = iter_source_files(root)
    texts = {p: read_text(p) for p in sources}
    all_source_text = "\n".join(texts.values())

    # ===== 密钥安全（web 与 miniprogram 都必查） =====
    env_example_path = next((root / n for n in ENV_TEMPLATE_NAMES if (root / n).is_file()), None)
    example_text = read_text(env_example_path) if env_example_path else ""
    add(".env.example", PASS if env_example_path else FAIL,
        "存在" if env_example_path else "缺少 .env.example（提交用模板，只放键名）")

    gitignore = root / ".gitignore"
    gi = read_text(gitignore) if gitignore.is_file() else ""
    if gi:
        ok_gi, gi_detail = check_gitignore_env(root, gi)
        add(".gitignore 忽略密钥", PASS if ok_gi else FAIL, gi_detail)
    else:
        add(".gitignore 忽略密钥", WARN, "未找到 .gitignore（非 Git 项目可忽略）")

    secret_hits = []
    for p, text in texts.items():
        patterns = TEMPLATE_SCAN_PATTERNS if p.name in ENV_TEMPLATE_NAMES else SECRET_PATTERNS
        for pattern, label in patterns:
            if re.search(pattern, text):
                secret_hits.append("%s (%s)" % (p.relative_to(root), label))
    add("无硬编码密钥", PASS if not secret_hits else FAIL,
        "无" if not secret_hits else "%d 处: %s" % (len(secret_hits), ", ".join(secret_hits[:5])))

    bad_prefix = re.findall(
        r"NEXT_PUBLIC_\w*(?:SECRET|API_KEY|TOKEN|PASSWORD|DATABASE_URL)\w*",
        all_source_text + "\n" + example_text)
    add("密钥无 NEXT_PUBLIC_ 前缀", PASS if not bad_prefix else FAIL,
        "无" if not bad_prefix else "危险: " + ", ".join(sorted(set(bad_prefix))[:5]))

    # 密钥进日志 / 错误信息
    log_leaks = []
    log_re = re.compile(
        r"console\.(?:log|info|warn|error|debug)\s*\([^;]{0,200}?process\.env\.\w*(?:SECRET|KEY|TOKEN|PASSWORD)\w*")
    for p, text in texts.items():
        body = strip_comments(text)
        if log_re.search(body) or re.search(r"JSON\.stringify\(\s*process\.env\s*\)", body):
            log_leaks.append(str(p.relative_to(root)))
    add("密钥不进日志", PASS if not log_leaks else FAIL,
        "无" if not log_leaks else "日志打印密钥: " + ", ".join(log_leaks[:5]))

    # 客户端组件不得引用密钥类变量
    client_leaks = []
    for p, text in texts.items():
        if p.suffix in SOURCE_EXT and is_client_component(text):
            leaked = sorted(n for n in env_refs(text) if is_secret_env(n))
            if leaked:
                client_leaks.append("%s (%s)" % (p.relative_to(root), ", ".join(leaked)))
    add("客户端组件无密钥", PASS if not client_leaks else FAIL,
        "无" if not client_leaks else "客户端引用密钥变量: " + ", ".join(client_leaks[:5]))

    # 读密钥的服务端模块必须 import 'server-only'
    missing_server_only = []
    for p, text in texts.items():
        rel_parts = p.relative_to(root).parts
        if not ({"lib", "server"} & set(rel_parts[:-1])):
            continue
        if not any(is_secret_env(n) for n in env_refs(text)):
            continue
        if "server-only" not in text:
            missing_server_only.append(str(p.relative_to(root)))
    add("读密钥模块 server-only", PASS if not missing_server_only else FAIL,
        "无" if not missing_server_only else "缺少 import 'server-only': "
        + ", ".join(missing_server_only[:5]))

    # 环境变量与 .env.example 一致性（漏声明会导致部署即崩）
    if env_example_path:
        declared = {ln.split("=", 1)[0].strip() for ln in example_text.splitlines()
                    if "=" in ln and not ln.strip().startswith("#")}
        referenced = set()
        for text in texts.values():
            referenced |= env_refs(text)
        referenced = {n for n in referenced
                      if n not in PLATFORM_ENV and not n.startswith("VERCEL_")}
        undeclared = sorted(referenced - declared)
        add("环境变量已声明", PASS if not undeclared else FAIL,
            "全部已在 .env.example 声明" if not undeclared
            else "代码引用但未声明: " + ", ".join(undeclared[:8]))
        unused = sorted(declared - referenced)
        add("模板无冗余变量", PASS if not unused else WARN,
            "无" if not unused else "声明但未使用: " + ", ".join(unused[:8]))

    # 实际 .env 文件是否被 git 跟踪
    if (root / ".git").exists():
        tracked_env = []
        try:
            out = subprocess.run(["git", "-C", str(root), "ls-files"],
                                 capture_output=True, text=True,
                                 encoding="utf-8", errors="replace", timeout=10).stdout
            for line in out.splitlines():
                line = line.strip()
                if re.search(r"(^|/)\.env(\.[^/]*)?$", line) and "example" not in line and "sample" not in line:
                    tracked_env.append(line)
        except (OSError, subprocess.SubprocessError):
            pass
        add(".env 未被 Git 跟踪", FAIL if tracked_env else PASS,
            "未被跟踪" if not tracked_env
            else "检测到被跟踪: " + ", ".join(tracked_env[:5]) + "，立即移除并重置密钥")
    else:
        add(".env 未被 Git 跟踪", WARN, "非 Git 仓库，跳过")

    # ===== 小程序目标：密钥与台账即为全部 =====
    if target == "miniprogram":
        add("小程序密钥边界", PASS if not secret_hits else FAIL,
            "前端无密钥" if not secret_hits
            else "小程序前端不得持有任何密钥，必须经云函数调用")
        append_ledger_checks(root, results, multi_agent)
        return results

    # ===== 前端（统一 Next.js 全栈标准） =====
    add("Next.js 依赖", PASS if "next" in deps else FAIL,
        "next " + deps["next"] if "next" in deps else "未在 package.json 检测到 next 依赖")

    app_dir = next((d for d in ("app", "src/app") if (root / d).is_dir()), None)
    pages_dir = next((d for d in ("pages", "src/pages") if (root / d).is_dir()), None)
    if app_dir and not pages_dir:
        add("App Router", PASS, app_dir + "/")
    elif pages_dir and not app_dir:
        add("App Router", FAIL, "仅检测到 Pages Router")
    elif app_dir and pages_dir:
        add("App Router", WARN, "app/ 与 pages/ 同时存在")
    else:
        add("App Router", FAIL, "未找到 app/ 目录")

    comp_roots = [d for d in ("components", "src/components") if (root / d).is_dir()]
    if not comp_roots:
        add("组件目录", FAIL, "未找到 components/")
    else:
        base = root / comp_roots[0]
        missing = [d for d in ("ui", "layout", "features") if not (base / d).is_dir()]
        add("组件分层", PASS if not missing else FAIL,
            "ui/layout/features 齐全" if not missing else "缺少 " + ", ".join(missing))

        # 组件体积上限（规则写 ≤200 行，此前只靠人工核对）
        oversized = []
        for p in iter_source_files(base, JSX_EXT | {".ts"}):
            lines = len(read_text(p).splitlines())
            if lines > COMPONENT_MAX_LINES:
                oversized.append("%s(%d 行)" % (p.relative_to(root), lines))
        add("组件体积 ≤200 行", PASS if not oversized else WARN,
            "无超标组件" if not oversized else "建议拆分: " + ", ".join(oversized[:5]))

    lib_roots = [d for d in ("lib", "src/lib") if (root / d).is_dir()]
    if not lib_roots:
        add("函数目录 lib/", FAIL, "未找到 lib/")
    else:
        lib_base = root / lib_roots[0]
        files = iter_source_files(lib_base)
        add("函数目录 lib/", PASS if files else WARN,
            "%d 个源文件" % len(files) if files else "lib/ 为空")

        # 导出函数 JSDoc：排除纯类型/表结构/校验配置目录
        no_doc = []
        for p in files:
            rel = p.relative_to(lib_base).parts
            if any(part in ("db", "types", "validations", "constants") for part in rel[:-1]):
                continue
            if p.suffix not in (".ts", ".tsx"):
                continue
            for name in exported_functions_missing_jsdoc(read_text(p)):
                no_doc.append("%s#%s" % (p.relative_to(root), name))
        add("导出函数有 JSDoc", PASS if not no_doc else WARN,
            "无" if not no_doc else "%d 个函数缺注释: %s" % (len(no_doc), ", ".join(no_doc[:5])))

    layout = None
    for candidate in ("app/layout.tsx", "src/app/layout.tsx"):
        if (root / candidate).is_file():
            layout = root / candidate
            break
    if layout:
        add("SEO metadata", PASS if re.search(r"export const metadata|generateMetadata",
                                              read_text(layout)) else FAIL,
            str(layout.relative_to(root)))
    else:
        add("SEO metadata", FAIL, "未找到根布局 layout.tsx")

    seo_files = []
    for candidate in ("app/sitemap.ts", "src/app/sitemap.ts", "public/sitemap.xml",
                      "app/robots.ts", "src/app/robots.ts", "public/robots.txt"):
        if (root / candidate).is_file():
            seo_files.append(candidate)
    has_sitemap = any("sitemap" in f for f in seo_files)
    has_robots = any("robots" in f for f in seo_files)
    add("sitemap / robots", PASS if has_sitemap and has_robots else FAIL,
        ", ".join(seo_files) if seo_files else "均缺失")

    # ===== 品牌资产（内置 web-app-branding） =====
    def first_existing(candidates):
        return next((root / c for c in candidates if (root / c).is_file()), None)

    mark = first_existing(("public/logo-mark.svg", "public/brand/logo-mark.svg", "logo-mark.svg"))
    add("品牌图形 logo-mark.svg", PASS if mark else WARN,
        str(mark.relative_to(root)) if mark
        else "缺少 public/logo-mark.svg（见 references/branding-integration.md）")

    manifest = first_existing(("public/manifest.webmanifest", "public/manifest.json",
                               "app/manifest.ts", "app/manifest.json"))
    sw_file = first_existing(("public/sw.js", "app/sw.js"))
    add("品牌 manifest 与 SW", PASS if manifest and sw_file else WARN,
        "%s + %s" % (manifest.relative_to(root), sw_file.relative_to(root))
        if manifest and sw_file
        else "manifest=%s, sw=%s；两者齐全 Chrome 才给安装按钮"
             % (manifest.relative_to(root) if manifest else "缺",
                sw_file.relative_to(root) if sw_file else "缺"))

    if manifest:
        manifest_text = read_text(manifest)
        standalone = '"display"' in manifest_text and "standalone" in manifest_text
        add("manifest standalone", PASS if standalone else WARN,
            "display: standalone 已配置" if standalone else "缺少 display: standalone")
    else:
        add("manifest standalone", WARN, "未找到 manifest")

    if layout:
        layout_text = read_text(layout)
        has_brand_meta = ("manifest:" in layout_text and "appleWebApp" in layout_text
                          and ("icons:" in layout_text or "icon:" in layout_text))
        add("metadata 品牌字段", PASS if has_brand_meta else WARN,
            "manifest / icons / appleWebApp 齐全" if has_brand_meta
            else "layout metadata 缺少 manifest / icons / appleWebApp")
    else:
        add("metadata 品牌字段", WARN, "未找到根布局 layout.tsx")

    registered = [p for p, text in texts.items()
                  if "serviceWorker.register" in text or "navigator.serviceWorker" in text]
    add("SW 已注册", PASS if registered else WARN,
        ", ".join(str(p.relative_to(root)) for p in registered[:3]) if registered
        else "未见 navigator.serviceWorker.register；需在 'use client' 组件注册")

    # iOS 静默忽略 data: URI 的主屏图标 → 主屏变网页截图，属硬红线
    brand_scan = dict(texts)
    for p in iter_source_files(root, {".html", ".htm"}):
        brand_scan[p] = read_text(p)
    # 既覆盖 HTML 的 <link rel="apple-touch-icon" href="data:...">，
    # 也覆盖 Next.js metadata 的 icons.apple / icons: { ... data:image ... } 写法。
    data_uri_patterns = [
        r"apple-touch-icon[^\n]{0,200}data:image",
        r"data:image[^\n]{0,200}apple-touch-icon",
        r"icons\s*:\s*\{[^\n]{0,200}data:image",
        r"\bapple\s*:\s*['\"]data:image",
        r"href\s*=\s*['\"]data:image[^\n]{0,120}rel\s*=\s*['\"]icon",
    ]
    data_uri_hits = []
    for p, text in brand_scan.items():
        if any(re.search(pattern, text, re.I) for pattern in data_uri_patterns):
            data_uri_hits.append(str(p.relative_to(root)))
    add("主屏图标非 data URI", PASS if not data_uri_hits else FAIL,
        "无" if not data_uri_hits
        else "iOS 会忽略: " + ", ".join(data_uri_hits[:5]) + "（改用 http(s) PNG 直链）")

    png_assets = ("public/apple-touch-icon.png", "public/icon-192.png", "public/icon-512.png")
    missing_png = [c for c in png_assets if not (root / c).is_file()]
    add("全套 PNG 图标（进阶）", PASS if not missing_png else WARN,
        "apple-touch-icon / 192 / 512 齐全" if not missing_png
        else "缺少 " + ", ".join(missing_png)
        + "；轻量矢量交付可接受，做主屏/PWA 时跑 scripts/branding/make_icons.py")

    # 站内跳转必须用 next/link（裸 <a href="/x"> 不产生客户端路由）。
    # 例外：/api/ 是下载或数据端点，本就要走浏览器原生导航才能触发下载，不能用 Link。
    bare_anchors = []
    for p, text in texts.items():
        if p.suffix not in JSX_EXT:
            continue
        body = strip_comments(text)
        if re.search(r"<a\s[^>]*href\s*=\s*['\"]/(?!api/)(?!/)", body):
            bare_anchors.append(str(p.relative_to(root)))
    add("站内跳转用 next/link", PASS if not bare_anchors else WARN,
        "无" if not bare_anchors else "裸 <a> 跳站内: " + ", ".join(bare_anchors[:5]))

    # ===== 严格 TypeScript =====
    ts = root / "tsconfig.json"
    required = [
        "strict", "noUncheckedIndexedAccess", "noImplicitOverride",
        "noFallthroughCasesInSwitch", "exactOptionalPropertyTypes",
        "noUnusedLocals", "noUnusedParameters",
    ]
    if not ts.is_file():
        add("严格 TS 配置", FAIL, "缺少 tsconfig.json")
    else:
        content = re.sub(r"//.*", "", read_text(ts))
        missing = [k for k in required if not re.search(r'"%s"\s*:\s*true' % k, content)]
        add("严格 TS 配置", PASS if not missing else FAIL,
            "全部严格选项已开启" if not missing else "未开启: " + ", ".join(missing))

    # 禁止 any：只在类型位置匹配（`: any` / `as any` / `<any>` 等），JSX 文案不误报
    any_hits = []
    for p, text in texts.items():
        body = strip_comments(text)
        if any(re.search(pat, body) for pat in ANY_PATTERNS):
            any_hits.append(str(p.relative_to(root)))
    add("禁止 any", PASS if not any_hits else FAIL,
        "无" if not any_hits else "%d 处: %s" % (len(any_hits), ", ".join(any_hits[:5])))
    # @ts-ignore / @ts-nocheck 是注释指令：只认「注释标记紧跟指令」的写法，
    # 文档或配置里提到这个字符串不算违规。
    ts_ignore_re = re.compile(r"(?://|/\*|\*)\s*@ts-(?:ignore|nocheck)\b")
    ignore_hits = [str(p.relative_to(root)) for p, text in texts.items()
                   if any(ts_ignore_re.search(line) for line in text.splitlines())]
    add("禁止 @ts-ignore", PASS if not ignore_hits else FAIL,
        "无" if not ignore_hits else "%d 处: %s" % (len(ignore_hits), ", ".join(ignore_hits[:5])))

    # ===== 后端与数据库 =====
    local_db = sorted(set(deps) & LOCAL_DB_PACKAGES)
    add("无本地数据库依赖", PASS if not local_db else FAIL,
        "无" if not local_db else "发现: " + ", ".join(local_db))
    cloud_db = sorted(set(deps) & CLOUD_DB_PACKAGES)
    add("云端数据库/ORM 依赖",
        PASS if cloud_db else WARN,
        ", ".join(cloud_db) if cloud_db
        else "未检测到数据库依赖；若本项目确无数据存储需求可忽略（登记台账说明）")

    # 数据库统一 Neon：Supabase 只作为存量例外（WARN 并要求登记）
    if NEON_DRIVER in deps:
        add("Neon 驱动依赖", PASS, NEON_DRIVER + " 已安装")
    elif "@supabase/supabase-js" in deps:
        add("Neon 驱动依赖", WARN,
            "检测到 Supabase；新建项目一律 Neon，存量项目须在台账技术债登记")
    else:
        add("Neon 驱动依赖", WARN,
            "未检测到 @neondatabase/serverless；无数据存储的纯展示站可忽略")

    # 前后端一体：页面与 API 同工程，默认不另起 express 系后端
    separate_fail = sorted(set(deps) & SEPARATE_BACKEND_FAIL)
    separate_warn = sorted(set(deps) & SEPARATE_BACKEND_WARN)
    if separate_fail:
        add("前后端一体", FAIL,
            "检测到独立后端框架 " + ", ".join(separate_fail)
            + "；Next.js 应承载页面与 API（Route Handlers / Server Actions）")
    elif separate_warn:
        add("前后端一体", WARN,
            "检测到 Hono（文档登记的 Edge 例外）：须在台账说明为何不能放进 Next.js Route Handler")
    else:
        add("前后端一体", PASS, "未检测到独立后端框架")

    has_api_route = any("api" in p.relative_to(root).parts
                        and p.name in ("route.ts", "route.js") for p in sources)
    has_server_action = any("'use server'" in text or '"use server"' in text
                            for text in texts.values())
    add("前后端一体入口", PASS if has_api_route or has_server_action else WARN,
        "检测到 Route Handler / Server Action" if (has_api_route or has_server_action)
        else "未见 app/api/**/route.ts 或 'use server'；纯展示站可忽略")

    # 连接串必须来自环境变量（此前只要出现任意 process.env 就 PASS，属假阳性）
    db_url_refs = sorted(n for n in env_refs(all_source_text)
                         if n in ("DATABASE_URL", "POSTGRES_URL", "POSTGRES_PRISMA_URL",
                                  "NEON_DATABASE_URL", "SUPABASE_DB_URL"))
    if cloud_db:
        add("连接串走环境变量", PASS if db_url_refs else FAIL,
            "读取 " + ", ".join(db_url_refs) if db_url_refs
            else "有数据库依赖但未从环境变量读取连接串")
    else:
        add("连接串走环境变量", WARN,
            "未检测到数据库依赖，跳过" if not db_url_refs
            else "读取 " + ", ".join(db_url_refs))

    zod_used = bool(re.search(r"\bz\.[A-Za-z]", all_source_text))
    if zod_used:
        add("Zod 校验", PASS, "检测到 z.* 运行时校验")
    elif "zod" in deps:
        add("Zod 校验", WARN, "已安装 zod 但未见 z.* 使用")
    else:
        add("Zod 校验", WARN, "未检测到 zod")

    # 版本号单一真源（防止 package.json 与源码常量脱节的旧问题）
    if pkg_version:
        literals = []
        for p, text in texts.items():
            for name, value in VERSION_LITERAL_RE.findall(strip_comments(text)):
                literals.append((str(p.relative_to(root)), name, value))
        conflicts = [x for x in literals if x[2] != pkg_version]
        same = [x for x in literals if x[2] == pkg_version]
        if conflicts:
            add("版本号单一真源", FAIL,
                "与 package.json(%s) 冲突: %s" % (pkg_version,
                                            ", ".join("%s %s=%s" % (f, n, v) for f, n, v in conflicts[:5])))
        elif same:
            add("版本号单一真源", WARN,
                "源码另有版本常量（值一致），建议改为从 package.json 读取")
        else:
            add("版本号单一真源", PASS, "package.json %s 为唯一来源" % pkg_version)
    else:
        add("版本号单一真源", WARN, "package.json 缺少 version 字段")

    # ===== 工程配置（模板见 assets/） =====
    eslint_cfg = [n for n in ("eslint.config.mjs", "eslint.config.js", "eslint.config.ts",
                              ".eslintrc.js", ".eslintrc.json", ".eslintrc.cjs")
                  if (root / n).is_file()]
    add("ESLint 配置", PASS if eslint_cfg else WARN,
        eslint_cfg[0] if eslint_cfg else "缺少 ESLint 配置（见 assets/eslint.config.mjs）")

    prettier_cfg = [n for n in ("prettier.config.mjs", "prettier.config.js",
                                ".prettierrc", ".prettierrc.json", ".prettierrc.js")
                    if (root / n).is_file()]
    add("Prettier 配置", PASS if prettier_cfg else WARN,
        prettier_cfg[0] if prettier_cfg else "缺少 Prettier 配置（见 assets/prettier.config.mjs）")

    next_cfg = next((root / n for n in ("next.config.ts", "next.config.mjs",
                                        "next.config.js") if (root / n).is_file()), None)
    if next_cfg:
        cfg_text = read_text(next_cfg)
        has_headers = "headers" in cfg_text
        has_frame = "X-Frame-Options" in cfg_text or "frame-ancestors" in cfg_text
        add("安全响应头", PASS if has_headers and has_frame else WARN,
            str(next_cfg.relative_to(root)) + ("（含 headers 与防嵌套）"
                                               if has_headers and has_frame
                                               else "缺少 headers 或 X-Frame-Options，见 assets/next.config.ts"))
    else:
        add("安全响应头", WARN, "未找到 next.config.*（见 assets/next.config.ts）")

    # ===== 多 Agent 协作 =====
    append_ledger_checks(root, results, multi_agent)
    return results


def append_ledger_checks(root, results, multi_agent):
    """台账检查：五章必备 + 技术债/交接建议 + 变更记录非空 + 共享契约目录。"""
    def add(name, status, detail=""):
        results.append((name, status, detail))

    ledger_path = next(
        (root / name for name in ("LEDGER.md", "docs/LEDGER.md",
                                  "ledger.md", "docs/ledger.md")
         if (root / name).is_file()), None)
    if ledger_path is None:
        add("开发台账 LEDGER",
            FAIL if multi_agent else WARN,
            "缺少 LEDGER.md（多 Agent 项目必填）" if multi_agent
            else "未找到 LEDGER.md（单 Agent 可忽略，多 Agent 必填）")
        return

    ledger_text = read_text(ledger_path)
    required_sections = ["模块所有权", "任务看板", "变更记录", "接口契约", "待决策"]
    missing = [s for s in required_sections if s not in ledger_text]
    add("开发台账 LEDGER", PASS if not missing else FAIL,
        str(ledger_path.relative_to(root)) + "（五章齐全）" if not missing
        else "缺少章节: " + ", ".join(missing))

    optional_sections = ["技术债", "交接"]
    lacking = [s for s in optional_sections if s not in ledger_text]
    add("台账技术债与交接", PASS if not lacking else WARN,
        "技术债与交接章节齐全" if not lacking else "缺少章节: " + ", ".join(lacking))

    # 变更记录须有非模板的真实记录行
    match = re.search(r"^## \d+\.\s*变更记录(.*?)(?=^## |\Z)",
                      ledger_text, re.S | re.M)
    log_body = match.group(1) if match else ""
    real_entries = [line for line in log_body.splitlines()
                    if re.match(r"\|\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}", line)
                    and "—" not in line]
    add("变更记录非空", PASS if real_entries else WARN,
        "%d 条真实记录" % len(real_entries) if real_entries
        else "只有模板行，交付时需写入实际变更")

    if multi_agent:
        contract_dirs = [d for d in ("lib/types", "contracts", "src/lib/types")
                         if (root / d).is_dir()]
        add("共享契约目录", PASS if contract_dirs else WARN,
            ", ".join(contract_dirs) if contract_dirs
            else "建议建 lib/types/ 或 contracts/ 存放前后端共用类型")

    # 请求闭环：多 Agent 项目应至少有一条 REQ 记录
    if multi_agent and "REQ-" not in ledger_text:
        add("请求闭环有记录", WARN, "台账第 5 章尚无 REQ 记录")


def summarize(results):
    failed = sum(1 for _, s, _ in results if s == FAIL)
    warned = sum(1 for _, s, _ in results if s == WARN)
    return {"passed": len(results) - failed - warned, "failed": failed, "warned": warned}


def render_text(results, root, multi_agent, target):
    lines = []
    lines.append("项目：" + str(root))
    mode = "多 Agent（台账必填）" if multi_agent else "单项目默认"
    scope = "小程序（仅密钥安全与台账）" if target == "miniprogram" else "Next.js 全栈（统一标准）"
    lines.append("模式：" + mode + "｜范围：" + scope)
    lines.append("=" * 72)
    for name, status, detail in results:
        lines.append("[%-4s] %-24s %s" % (status, name, detail))
    lines.append("=" * 72)
    stat = summarize(results)
    lines.append("结果：%d 通过 / %d 失败 / %d 警告"
                 % (stat["passed"], stat["failed"], stat["warned"]))
    if stat["failed"]:
        lines.append("交付阻断：请修复全部 FAIL 项后重新自检。")
    else:
        lines.append("机械检查通过；WARN 项需登记台账第 7 章技术债。")
        lines.append("人工核对：每页唯一 h1、图片 alt、JSX 复用、SQL 注入、鉴权完整性、业务测试。")
        lines.append("品牌验收：线上跑 scripts/branding/verify_homescreen.py --url <地址>，须 FAIL 0。")
    return "\n".join(lines), stat["failed"]


def render_report(results, root, multi_agent, target):
    """生成可归档的 Markdown 交付验收报告。"""
    stat = summarize(results)
    scope = "小程序（仅密钥安全与台账）" if target == "miniprogram" else "Next.js 全栈"
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    lines = [
        "# 交付验收报告",
        "",
        "| 项 | 内容 |",
        "|---|---|",
        "| 项目路径 | `%s` |" % root,
        "| 检查范围 | %s |" % scope,
        "| 协作模式 | %s |" % ("多 Agent" if multi_agent else "单项目"),
        "| 检查时间 | %s |" % now,
        "| 结论 | %s |" % ("不通过（存在 FAIL，禁止交付）" if stat["failed"]
                          else "通过（FAIL 0）"),
        "",
        "## 机械检查明细",
        "",
        "| 状态 | 检查项 | 说明 |",
        "|---|---|---|",
    ]
    for name, status, detail in results:
        lines.append("| %s | %s | %s |" % (status, name, detail.replace("|", "\\|")))
    lines += [
        "",
        "## 汇总",
        "",
        "- 通过：%d" % stat["passed"],
        "- 失败（阻断交付）：%d" % stat["failed"],
        "- 警告（登记技术债）：%d" % stat["warned"],
        "",
        "## 人工核对项（脚本无法机械判定）",
        "",
        "- [ ] 每页唯一 `<h1>`，语义化标签合理",
        "- [ ] 所有图片有有意义 alt",
        "- [ ] 同一 UI 片段未在多处重复（复用性抽查）",
        "- [ ] 数据库查询参数化，无 SQL 拼接",
        "- [ ] 每个 API 端点校验身份，userId 来自服务端会话",
        "- [ ] 核心计算函数有单元测试，关键流程有集成测试",
        "- [ ] `npx tsc --noEmit` 零错误、`npm run build` 成功",
        "- [ ] 品牌图形配色与页面 `:root` 同源；中文只出现在横版锁定",
        "- [ ] 线上 `verify_homescreen.py --url <地址>` 为 `FAIL 0`；旧主屏图标已删除并用 Safari 复验",
        "",
        "## 技术债登记",
        "",
        "上述 WARN 项须逐条写入 `LEDGER.md` 第 7 章，注明原因、影响与计划处理时间。",
        "",
        "---",
        "",
        "报告由 `check_standards.py --report` 生成。",
    ]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(
        description="应用开发标准自检（统一 Next.js 全栈 / 小程序密钥模式）")
    parser.add_argument("project", help="项目根目录")
    parser.add_argument("--multi-agent", action="store_true",
                        help="多 Agent 协作模式：台账缺失视为 FAIL")
    parser.add_argument("--target", choices=("web", "miniprogram"), default="web",
                        help="检查范围：web（默认，完整检查）/ miniprogram（仅密钥与台账）")
    parser.add_argument("--report", metavar="PATH",
                        help="同时生成 Markdown 交付验收报告到指定路径")
    parser.add_argument("--json", action="store_true", help="输出 JSON（供自动化解析）")
    args = parser.parse_args()
    root = pathlib.Path(args.project).expanduser().resolve()
    if not root.is_dir():
        msg = {"error": "目录不存在: %s" % str(root)}
        print(json.dumps(msg, ensure_ascii=False) if args.json else msg["error"])
        return 2

    results = check(root, args.multi_agent, args.target)
    stat = summarize(results)
    exit_code = 1 if stat["failed"] else 0

    if args.report:
        report_path = pathlib.Path(args.report).expanduser()
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(render_report(results, root, args.multi_agent, args.target),
                               encoding="utf-8")
        if not args.json:
            print("验收报告已写入：" + str(report_path))

    if args.json:
        print(json.dumps({
            "project": str(root),
            "multi_agent": args.multi_agent,
            "target": args.target,
            "results": [{"name": n, "status": s, "detail": d} for n, s, d in results],
            "passed": stat["passed"],
            "failed": stat["failed"],
            "warned": stat["warned"],
            "exit_code": exit_code,
        }, ensure_ascii=False, indent=2))
    else:
        text, _ = render_text(results, root, args.multi_agent, args.target)
        print(text)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
