import { expect, it, vi } from 'vitest';
import { pilotModel } from './provider.ts';

it('sends one strict, tool-free, nonstored request with a fixed provider', async () => {
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const request = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(request).toMatchObject({
      store: false,
      stream: false,
      tool_choice: 'none',
      max_output_tokens: 4000,
      text: { format: { strict: true, name: 'pilot_decision_v1' } },
    });
    return new Response(
      JSON.stringify({
        id: 'synthetic',
        object: 'response',
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: '{}', annotations: [] }],
          },
        ],
        usage: {},
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  });
  expect(
    (await pilotModel('synthetic', fetcher).infer('synthetic fixture')).text,
  ).toBe('{}');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(
    'https://api.openai.com/v1/responses',
  );
});

it('rejects incomplete responses and requests beyond the spend reservation', async () => {
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({ id: 'synthetic', status: 'incomplete', output: [] }),
        { headers: { 'content-type': 'application/json' } },
      ),
  );
  const model = pilotModel('synthetic', fetcher);
  await expect(model.infer('synthetic')).rejects.toThrow('Incomplete');
  await expect(model.infer('x'.repeat(90 * 1024))).rejects.toThrow(
    'reservation',
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
});
