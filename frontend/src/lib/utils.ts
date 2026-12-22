import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Joins class names; a later Tailwind class wins over an earlier one ("px-2" then "px-4" = "px-4"). shadcn/ui uses it too. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
