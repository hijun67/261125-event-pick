import { adminOverview } from '../../../server/admin.mjs';

export const onRequestGet = (context) => adminOverview(context);
