import { PERM } from 'hydrooj';
import { trustedDomainId } from './domain';

/** Add only data for Hydro's existing profile extension slot. No native template override. */
export function applyProfileLearning(ctx: any) {
  ctx.on('handler/after/UserDetail#get', (handler: any) => {
    const body = handler.response?.body, uid = Number(handler.user?._id);
    if (handler.response?.template !== 'user_detail.html' || !body?.isSelfProfile || body.udoc?._id !== uid
      || !Number.isSafeInteger(uid) || uid <= 1 || !handler.user.hasPerm?.(PERM.PERM_VIEW)) return;
    try {
      trustedDomainId(handler);
      body.learningData = { ...body.learningData, practiceFrameUrl: handler.url('class_summary_learning_data') };
    } catch { /* Optional profile integration must never interrupt the native profile. */ }
  });
}
