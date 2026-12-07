import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'ghost';
  children: ReactNode;
}

/** 全站按钮统一走 globals.css 的 .btn 语法；不再维护第二套样式。 */
export function Button({ variant = 'primary', children, className = '', ...rest }: ButtonProps) {
  const finalClassName = `btn ${variant === 'primary' ? 'btn-primary' : 'btn-ghost'} ${className}`.trim();
  return (
    <button type="button" className={finalClassName} {...rest}>
      {children}
    </button>
  );
}
