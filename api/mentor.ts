import {
  getMentorStatusPayload,
  handleMentorPost,
  type MentorRequestBody,
} from '../shared/mentorCore';

export default async function handler(req: any, res: any): Promise<void> {
  const env = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };

  if (req.method === 'GET') {
    const result = getMentorStatusPayload(env);
    res.statusCode = result.status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(result.body));
    return;
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }

  let body: MentorRequestBody;
  if (req.body && typeof req.body === 'object') {
    body = req.body as MentorRequestBody;
  } else {
    const rawBody = await new Promise<string>((resolve) => {
      let data = '';
      req.on('data', (chunk: unknown) => {
        data += String(chunk);
      });
      req.on('end', () => resolve(data));
    });
    body = JSON.parse(rawBody || '{}') as MentorRequestBody;
  }

  const result = await handleMentorPost(body, env);
  res.statusCode = result.status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(result.body));
}
