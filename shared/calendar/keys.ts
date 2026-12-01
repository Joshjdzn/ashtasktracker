// The local calendar's key: the same for every account (keys are unique per
// account), so a device offline can name the calendar its first appointment
// goes in before the server has made it.

import { derivedKey } from '../keys';

export const LOCAL_CALENDAR_KEY = derivedKey('calendar', 'local', 'appointments');
