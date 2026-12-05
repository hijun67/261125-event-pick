import { adminSubmission } from '../../../server/admin.mjs';

export const onRequestGet = (context) => adminSubmission(context);
