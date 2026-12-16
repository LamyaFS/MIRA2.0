// Remote staff alerts for the signed-in therapist (RLS + get_my_staff_alerts():
// only the therapist's linked patients and own group sessions; patients get nothing).

import { parseStaffAlerts, type StaffAlert } from '@/lib/staffAlerts';
import { supabase } from '@/lib/supabase';

import { run } from './shared';

export function fetchMyStaffAlerts(): Promise<StaffAlert[]> {
  return run(async () => {
    const { data, error } = await supabase.rpc('get_my_staff_alerts');
    if (error) throw error;
    return parseStaffAlerts(data);
  });
}

export function acknowledgeStaffAlert(alertId: string): Promise<void> {
  return run(async () => {
    const { error } = await supabase.rpc('acknowledge_staff_alert', { p_alert_id: alertId });
    if (error) throw error;
  });
}
