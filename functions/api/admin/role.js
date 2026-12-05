import { adminRole } from '../../../server/admin.mjs';

export const onRequestPost = (context) => adminRole(context);
