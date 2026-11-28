import { Bot, Code, Eraser, FileText, Flag, Globe, GitBranch, Merge, Search, Sparkles, Variable, Zap, Box, type LucideIcon } from "lucide-react";

const ICONS: Record<string, LucideIcon> = { Bot, Code, Eraser, FileText, Flag, Globe, GitBranch, Merge, Search, Sparkles, Variable, Zap };

export function NodeIcon({ name, size = 14, className }: { name: string; size?: number; className?: string }) {
  const Icon = ICONS[name] ?? Box;
  return <Icon size={size} className={className} />;
}
