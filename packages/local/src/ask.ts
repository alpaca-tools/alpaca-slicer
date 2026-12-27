/**
 * The last look before a print, where the slicer has no window for it. The agent's program puts it to its
 * user as a form (MCP calls that elicitation), and the agent gets no say in what they answer.
 */
import {
  type InputRequiredResult,
  inputRequired,
  inputResponse,
  type ServerContext,
} from '@modelcontextprotocol/server';
import type { Spool } from './types.ts';

/** What the page says about a print that could start. */
export interface Question {
  id: string;
  printer: string;
  /** Like “Alpaca, 40 min, 8 g”. */
  title: string;
  /** The build plate that has to be on the printer. */
  plate: string;
  needs: Array<{ slot: number; type: string; color: string }>;
  spools: Spool[];
  /** The spool that fits best for each of them. */
  slots: Array<number | null>;
}

export interface Yes {
  slots: number[];
  levelling: boolean;
  timelapse: boolean;
}

const KEY = 'print';
const field = (i: number) => `filament_${i + 1}`;
const fitting = ({ needs, spools }: Question, i: number) =>
  spools.filter((spool) => spool.type === needs[i].type);
const nameOf = ({ name, type, color, place }: Spool) =>
  [name ?? type, color, place].filter(Boolean).join(', ');

export function questionFor(question: Question): InputRequiredResult {
  const { id, printer, title, plate, needs, slots } = question;
  const filaments = needs.map(({ slot, type, color }, i) => [
    field(i),
    {
      type: 'string' as const,
      title: `Filament ${slot + 1}, ${type}, ${color}`,
      oneOf: fitting(question, i).map((s) => ({ const: String(s.slot), title: nameOf(s) })),
      // For programs that only have a field for text.
      description: fitting(question, i)
        .map((s) => `${s.slot}: ${nameOf(s)}`)
        .join('; '),
      ...(slots[i] === null ? {} : { default: String(slots[i]) }),
    },
  ]);
  return inputRequired({
    requestState: id,
    inputRequests: {
      [KEY]: inputRequired.elicit({
        message: `Print on ${printer}? ${title}. Make sure that the ${plate} is on it and empty.`,
        requestedSchema: {
          type: 'object',
          properties: {
            ...Object.fromEntries(filaments),
            levelling: { type: 'boolean', title: 'Level the plate first', default: true },
            timelapse: { type: 'boolean', title: 'Record a timelapse', default: false },
          },
          required: needs.map((_, i) => field(i)),
        },
      }),
    },
  });
}

/** What the user has said. Null for a no. Fails when it isn't an answer to this question. */
export function answerTo(
  question: Question,
  responses: ServerContext['mcpReq']['inputResponses'],
): Yes | null {
  const said = inputResponse(responses, KEY);
  if (said.kind !== 'elicit') throw new Error('The user hasn’t answered. Ask again.');
  if (said.action !== 'accept') return null;
  const { content = {} } = said;
  const slots = question.needs.map((_, i) => {
    const spool = fitting(question, i).find((s) => String(s.slot) === content[field(i)]);
    if (!spool) throw new Error('It isn’t clear which filament to print with. Ask again.');
    return spool.slot;
  });
  return { slots, levelling: content.levelling !== false, timelapse: content.timelapse === true };
}
