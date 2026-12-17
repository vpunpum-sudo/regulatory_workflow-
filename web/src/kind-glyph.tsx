import { BadgeCheck, Bell, Clock, Cog, User, Workflow, Zap, type LucideIcon } from 'lucide-react';

/** A small picture per kind of step, so steps that share a shape can still be told apart at a glance. */
const GLYPHS: Record<string, LucideIcon> = {
  task: User,
  approval: BadgeCheck,
  service: Cog,
  notify: Bell,
  timer: Clock,
  wait: Zap,
  subflow: Workflow,
};

export function KindGlyph({ kind, size = 14, className }: { kind: string; size?: number; className?: string }) {
  const Icon = GLYPHS[kind];
  return Icon ? <Icon className={className} size={size} strokeWidth={2} aria-hidden="true" /> : null;
}
