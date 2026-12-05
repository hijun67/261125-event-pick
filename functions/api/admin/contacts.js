import { adminContacts } from '../../../server/admin.mjs';

export const onRequestGet = (context) => adminContacts(context);
