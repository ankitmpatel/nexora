import {
  Bot,
  Code,
  Database,
  Eraser,
  FileText,
  Flag,
  Globe,
  GitBranch,
  Link,
  Mail,
  Merge,
  MessageSquare,
  Repeat,
  ScanText,
  Search,
  ShieldCheck,
  Sparkles,
  Split,
  Timer,
  Variable,
  Workflow,
  Zap,
  Box,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = { Bot, Code, Database, Eraser, FileText, Flag, Globe, GitBranch, Link, Mail, Merge, MessageSquare, Repeat, ScanText, Search, ShieldCheck, Sparkles, Split, Timer, Variable, Workflow, Zap };

export function NodeIcon({ name, size = 14, className }: { name: string; size?: number; className?: string }) {
  const Icon = ICONS[name] ?? Box;
  return <Icon size={size} className={className} />;
}
