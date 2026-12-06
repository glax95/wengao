import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './Button.module.css';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 视觉样式：主按钮或次要按钮 */
  variant?: 'primary' | 'ghost';
  children: ReactNode;
}

/**
 * 全站统一按钮。改这一个文件，所有使用点的样式同步变化。
 * 需要 onClick 等交互时，由调用方以客户端组件包裹，本组件本身保持服务端可用。
 */
export function Button({ variant = 'primary', children, ...rest }: ButtonProps) {
  const className = variant === 'primary' ? styles.primary : styles.ghost;
  return (
    <button type="button" className={className} {...rest}>
      {children}
    </button>
  );
}
