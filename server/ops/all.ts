// Every op's handler: tasks and the library (handlers.ts), routines, pauses,
// occurrences and timers (routines/handlers.ts), notes, Nudge and area reviews (people/handlers.ts), custom fields,
// templates, the weekly review and attachments (projects/handlers.ts), appointments, links, time blocks and calendars (calendar/handlers.ts), approved proposals and suggestion decisions (intel/handlers.ts). Typed so that a new op type without a handler doesn't compile.
import { type Handlers, TASK_HANDLERS } from './handlers';
import { ROUTINE_HANDLERS } from '../routines/handlers';
import { PEOPLE_HANDLERS } from '../people/handlers';
import { TOOL_HANDLERS } from '../projects/handlers';
import { CALENDAR_HANDLERS } from '../calendar/handlers';
import { INTEL_HANDLERS } from '../intel/handlers';

export const HANDLERS: Handlers = { ...TASK_HANDLERS, ...ROUTINE_HANDLERS, ...PEOPLE_HANDLERS, ...TOOL_HANDLERS, ...CALENDAR_HANDLERS, ...INTEL_HANDLERS };
