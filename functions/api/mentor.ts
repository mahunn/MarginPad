import {
  getMentorStatusPayload,
  handleMentorPost,
  type MentorRequestBody,
  type MentorServerEnv,
} from '../../shared/mentorCore';

export type Env = MentorServerEnv;

export const onRequestGet = async (context: {
  env: Env;
}): Promise<Response> => {
  const result = getMentorStatusPayload(context.env);
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'Content-Type': 'application/json' },
  });
};

/**
 * Cloudflare Pages Function: POST /api/mentor
 * Supports Claude (Anthropic / MWAPI) and Google Gemini keys at $0 hosting cost.
 */
export const onRequestPost = async (context: {
  request: Request;
  env: Env;
}): Promise<Response> => {
  const body = (await context.request.json().catch(() => ({}))) as MentorRequestBody;
  const result = await handleMentorPost(body, context.env);
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'Content-Type': 'application/json' },
  });
};
