import { gate } from '../../../server/api.mjs';

export const onRequestPost = (context) => gate(context);
