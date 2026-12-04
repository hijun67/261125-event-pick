import { register } from '../../../server/api.mjs';

export const onRequestPost = (context) => register(context);
