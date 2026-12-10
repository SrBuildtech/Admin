import type { ComponentPropsWithoutRef } from 'react'
import type { LucideIcon } from 'lucide-react'

type ToolbarButtonProps = ComponentPropsWithoutRef<'button'> & {
  icon: LucideIcon
  variant?: 'accent' | 'neutral'
}

export function ToolbarButton({ icon: Icon, variant = 'neutral', type = 'button', className, children, ...props }: ToolbarButtonProps) {
  return <button {...props} type={type}
    className={className ? `toolbar-button toolbar-button--${variant} ${className}` : `toolbar-button toolbar-button--${variant}`}>
    <Icon size={20} aria-hidden="true"/>
    <span className="toolbar-button-label">{children}</span>
  </button>
}
