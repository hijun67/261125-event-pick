import { adminSubmissions } from '../../../server/admin.mjs';

export const onRequestGet = (context) => adminSubmissions(context);
