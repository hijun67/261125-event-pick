import { adminMembers } from '../../../server/admin.mjs';

export const onRequestGet = (context) => adminMembers(context);
