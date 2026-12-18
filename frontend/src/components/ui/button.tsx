import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-[5px] text-sm font-medium whitespace-nowrap select-none cursor-pointer transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick disabled:pointer-events-none disabled:opacity-45",
  {
    variants: {
      variant: {
        default: "border border-brick bg-brick text-white hover:bg-brick/90 active:bg-brick/80",
        outline:
          "border border-rule-grey/80 bg-white text-ink hover:border-ink/40 hover:bg-sand-light active:bg-warm-sand",
        ghost: "border border-transparent text-ink hover:bg-sand-deep/50 active:bg-sand-deep/75",
      },
      size: {
        default: "h-10 px-4",
        icon: "size-10",
        small: "h-10 px-3 text-sm",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Component = asChild ? Slot : "button";
  return <Component className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
