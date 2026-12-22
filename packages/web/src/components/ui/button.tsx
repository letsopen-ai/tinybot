import { Button as AriaButton, type ButtonProps as AriaButtonProps } from "react-aria-components";
import { cn } from "@/lib/utils";

export interface ButtonProps extends AriaButtonProps {
  variant?: "solid" | "surface" | "ghost";
  size?: "sm" | "md";
}

const variantClasses: Record<NonNullable<ButtonProps["variant"]>, string> = {
  solid:
    "bg-[var(--accent)] text-[var(--on-accent)] shadow-xs data-[hovered]:brightness-95 data-[pressed]:scale-[0.98]",
  surface:
    "bg-[var(--paper)] text-[var(--ink)] border border-[var(--line)] data-[hovered]:bg-[var(--frost)] data-[pressed]:scale-[0.98]",
  ghost:
    "bg-transparent text-[var(--ink)] data-[hovered]:bg-[var(--frost)] data-[pressed]:scale-[0.98]",
};

const sizeClasses: Record<NonNullable<ButtonProps["size"]>, string> = {
  sm: "h-9 rounded-xl px-3.5 text-sm font-semibold",
  md: "h-11 rounded-2xl px-4 text-sm font-bold",
};

/**
 * shadcn/ui-style button primitive backed by React Aria (`react-aria-components`).
 */
export function Button({
  className,
  variant = "surface",
  size = "md",
  ...props
}: ButtonProps) {
  return (
    <AriaButton
      {...props}
      className={(renderProps) =>
        cn(
          "inline-flex cursor-pointer items-center justify-center gap-2 transition outline-none",
          "data-[focus-visible]:ring-3 data-[focus-visible]:ring-[var(--ink)] data-[focus-visible]:ring-offset-2",
          "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
          variantClasses[variant],
          sizeClasses[size],
          typeof className === "function" ? className(renderProps) : className,
        )
      }
    />
  );
}
