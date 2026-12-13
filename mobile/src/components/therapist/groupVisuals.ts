// Badge tones for group-session and member statuses (MIRA 2.0).

import type { BadgeTone } from '@/components/ui/Badge';
import type { GroupStatus, MemberStatus } from '@/lib/groupSessions';

export const GROUP_STATUS_TONES: Record<GroupStatus, BadgeTone> = {
  scheduled: 'primary',
  lobby: 'warning',
  in_progress: 'warning',
  completed: 'success',
  cancelled: 'neutral',
};

export const MEMBER_STATUS_TONES: Record<MemberStatus, BadgeTone> = {
  expected: 'neutral',
  linked: 'success',
  absent: 'danger',
};
