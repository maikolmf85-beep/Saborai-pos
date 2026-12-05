export const NYZA_OPENAI_TOOLS = [
  {
    type: 'function',
    name: 'createTable',
    description: 'Propone crear una mesa en un salón ya configurado. La interfaz pedirá confirmación.',
    parameters: {
      type: 'object',
      properties: {
        salonName: { type: 'string', description: 'Nombre exacto del salón o zona.' },
        tableNumber: { type: 'number', description: 'Número de la mesa que se desea crear.' }
      },
      required: ['salonName', 'tableNumber'],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: 'function',
    name: 'navigateTo',
    description: 'Propone abrir una sección del POS; la interfaz pedirá confirmación.',
    parameters: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['tables', 'billing', 'kds', 'menu'], description: 'Sección destino.' }
      },
      required: ['view'],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: 'function',
    name: 'openCashRegister',
    description: 'Propone abrir el control de turno y caja; la interfaz pedirá confirmación.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false
    },
    strict: true
  }
] as const;

export interface NyzaChatMessage {
  sender: 'ai' | 'user';
  text: string;
}

export function buildNyzaOpenAIRequest(
  instructions: string,
  messages: readonly NyzaChatMessage[],
  userText: string
) {
  return {
    instructions,
    input: [
      ...messages.map(message => ({
        role: message.sender === 'ai' ? 'assistant' : 'user',
        content: [{ type: message.sender === 'ai' ? 'output_text' : 'input_text', text: message.text.slice(0, 4000) }]
      })),
      { role: 'user', content: [{ type: 'input_text', text: userText }] }
    ],
    tools: NYZA_OPENAI_TOOLS,
    tool_choice: 'auto',
    parallel_tool_calls: false,
    max_output_tokens: 700
  };
}

export function mapNyzaFunctionCallToAction(call: unknown): Record<string, unknown> | null {
  if (!call || typeof call !== 'object' || Array.isArray(call)) return null;
  const typedCall = call as { name?: unknown; arguments?: unknown; args?: unknown };
  const rawArgs = typedCall.arguments ?? typedCall.args ?? {};
  let args: unknown = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return null;
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;

  if (typedCall.name === 'createTable') return { type: 'CREATE_TABLE', params: args };
  if (typedCall.name === 'navigateTo') return { type: 'NAVIGATE_TO', params: args };
  if (typedCall.name === 'openCashRegister') return { type: 'OPEN_CASH_REGISTER', params: {} };
  return null;
}
