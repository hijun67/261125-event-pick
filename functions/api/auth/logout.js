import { logout } from '../../../server/api.mjs';

export const onRequestPost = (context) => logout(context);
