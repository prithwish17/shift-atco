// Service Layer - Notification Service

import type { LeaveRequest } from '@/domain/leave';
import { supabase } from '@/integrations/supabase/client';
import { captureError } from '@/lib/sentryHelpers';

export class NotificationService {
  /**
   * Send approval request notification to supervisor
   */
  async sendApprovalRequestNotification(
    request: LeaveRequest,
    supervisorId: string
  ): Promise<void> {
    try {
      // invoke() reports HTTP failures in `error`; it does not throw.
      const { error } = await supabase.functions.invoke('send-notification', {
        body: {
          user_ids: [supervisorId],
          title: 'New Leave Request',
          body: `${request.employee_name} has submitted a ${request.leave_type} leave request for ${request.total_days} day(s).`,
          url: '/supervisor/leaves',
          category: 'leave_approval',
          metadata: {
            leave_request_id: request.id,
            employee_name: request.employee_name,
            leave_type: request.leave_type,
            total_days: request.total_days,
          },
        },
      });
      if (error) throw error;
    } catch (err) {
      captureError(err, { tags: { silent_failure: 'true', flow: 'approval_request_notification' } });
    }
  }
}

export const notificationService = new NotificationService();
