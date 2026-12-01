// Every op's handler: tasks and the library (handlers.ts), routines, pauses,
// occurrences and timers (routines/handlers.ts). Typed so that a new op type
// without a handler doesn't compile.
import { type Handlers, TASK_HANDLERS } from './handlers';
import { ROUTINE_HANDLERS } from '../routines/handlers';

export const HANDLERS: Handlers = { ...TASK_HANDLERS, ...ROUTINE_HANDLERS };
