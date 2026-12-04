import { createSubmission, listSubmissions } from '../../../server/api.mjs';

export const onRequestGet = (context) => listSubmissions(context);
export const onRequestPost = (context) => createSubmission(context);
