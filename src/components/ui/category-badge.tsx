import * as React from "react";
import { cn } from "@/lib/utils";

type CategoryBadgeProps = {
  name: string;
  color?: string | null;
  icon?: string | null;
  size?: "sm" | "xs";
  className?: string;
};

/**
 * High-contrast category pill that preserves the category's brand hue via
 * a subtle theme-aware tint, border, and color dot while keeping text on
 * `text-foreground` so light/neon/white category colors remain legible in
 * both light and dark modes.
 */
export function CategoryBadge({
  name,
  color,
  icon,
  size = "sm",
  className,
}: CategoryBadgeProps) {
  const style: React.CSSProperties | undefined = color
    ? {
        backgroundColor: `color-mix(in srgb, ${color} 14%, var(--card))`,
        borderColor: `color-mix(in srgb, ${color} 42%, var(--border))`,
      }
    : undefined;

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border font-medium text-foreground",
        size === "xs"
          ? "gap-1 px-1.5 py-0.5 text-[10px]"
          : "gap-1.5 px-2.5 py-0.5 text-xs",
        !color && "border-border bg-muted/60",
        className,
      )}
      style={style}
    >
      {color ? (
        <span
          aria-hidden
          className={cn(
            "flex-shrink-0 rounded-full ring-1 ring-black/20 dark:ring-white/30",
            size === "xs" ? "h-1.5 w-1.5" : "h-2 w-2",
          )}
          style={{ backgroundColor: color }}
        />
      ) : null}
      {icon ? <span>{icon}</span> : null}
      <span>{name}</span>
    </span>
  );
}
