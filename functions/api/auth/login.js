import { login } from '../../../server/api.mjs';

export const onRequestPost = (context) => login(context);
