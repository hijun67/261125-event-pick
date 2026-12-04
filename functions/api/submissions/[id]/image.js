import { submissionImage } from '../../../../server/api.mjs';

// /api/submissions/:id/image — 첫 번째 증빙 이미지
export const onRequestGet = (context) => submissionImage(context);
