import { me } from '../../../server/api.mjs';

export const onRequestGet = (context) => me(context);
