import { siteSettings } from '../../../server/admin.mjs';

export const onRequestGet = (context) => siteSettings(context);
