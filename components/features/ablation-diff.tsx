/** 浏览器端句段差异着色：只做集合比较，不生成或改写任何正文。 */
export function diffSentences(a: string, b: string): { onlyA: string[]; onlyB: string[] } {
  const split = (s: string) => s.split(/(?<=[。！？!?\n])|(?<=；;)/).map((x) => x.trim()).filter(Boolean);
  const as = split(a);
  const bs = split(b);
  const bset = new Set(bs);
  const aset = new Set(as);
  return {
    onlyA: as.filter((x) => !bset.has(x)),
    onlyB: bs.filter((x) => !aset.has(x)),
  };
}

export function markDiff(text: string, sentences: string[]): React.ReactNode[] {
  if (sentences.length === 0) return [text];
  const sorted = [...sentences].sort((x, y) => y.length - x.length);
  const parts: React.ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest.length > 0) {
    let hit = -1;
    for (const s of sorted) {
      const i = rest.indexOf(s);
      if (i >= 0) {
        hit = i;
        break;
      }
    }
    if (hit < 0) {
      parts.push(rest);
      break;
    }
    const sentence = sorted.find((s) => rest.startsWith(s, hit))!;
    if (hit > 0) parts.push(rest.slice(0, hit));
    parts.push(<mark key={key++} className="ablation-diff">{sentence}</mark>);
    rest = rest.slice(hit + sentence.length);
  }
  return parts;
}
