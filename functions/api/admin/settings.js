import { adminSettings } from '../../../server/admin.mjs';

export const onRequestGet = (context) => adminSettings(context);
export const onRequestPost = (context) => adminSettings(context);
