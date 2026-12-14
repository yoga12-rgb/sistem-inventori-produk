import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
  {
    variants: {
      variant: {
        default:
          "border-primary/30 bg-primary/15 text-primary dark:border-primary/40 dark:bg-primary/20 dark:text-orange-300",
        outline: "border-border bg-background/60 text-foreground",
        muted: "border-border/60 bg-muted text-muted-foreground",
        success:
          "border-emerald-600/30 bg-emerald-100 text-emerald-900 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-200",
        warning:
          "border-amber-600/35 bg-amber-100 text-amber-950 dark:border-amber-400/40 dark:bg-amber-500/20 dark:text-amber-200",
        danger:
          "border-red-600/30 bg-red-100 text-red-900 dark:border-red-400/35 dark:bg-red-500/20 dark:text-red-200",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

type BadgeProps = React.HTMLAttributes<HTMLSpanElement> &
  VariantProps<typeof badgeVariants>;

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
