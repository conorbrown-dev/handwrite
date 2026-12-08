'use strict';
// Adapters that turn settings into `async (system, user) => text`, or null when the librarian is off.
// Only the question and short excerpts of already-retrieved documentation are sent: never your editor's code.

async function viaVscodeLm(vscode, system, user, token) {
  const models = await vscode.lm.selectChatModels({});
  if (!models.length) {
    throw new Error('No VS Code language model is available (sign in to a provider such as GitHub Copilot).');
  }
  const msgs = [vscode.LanguageModelChatMessage.User(system + '\n\n' + user)];
  const res = await models[0].sendRequest(msgs, {}, token);
  let out = '';
  for await (const chunk of res.text) out += chunk;
  return out;
}

async function viaAnthropic({ apiKey, model }, system, user) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 400, system, messages: [{ role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error('Anthropic API error ' + res.status);
  const data = await res.json();
  return (data.content && data.content[0] && data.content[0].text) || '';
}

function makeLlm({ provider, model, anthropicKey }, vscode, token) {
  if (provider === 'vscode-lm' && vscode && vscode.lm) {
    return (system, user) => viaVscodeLm(vscode, system, user, token);
  }
  if (provider === 'anthropic' && anthropicKey) {
    return (system, user) => viaAnthropic({ apiKey: anthropicKey, model: model || 'claude-haiku-5-5' }, system, user);
  }
  return null;
}

module.exports = { makeLlm };
