import { patchSubmission, readSubmission, removeSubmission } from '../../../server/api.mjs';

export const onRequestGet = (context) => readSubmission(context);
export const onRequestPatch = (context) => patchSubmission(context);
export const onRequestDelete = (context) => removeSubmission(context);
