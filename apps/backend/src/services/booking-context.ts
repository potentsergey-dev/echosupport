import {
  addDays,
  getZonedDateParts,
  resolveRelativeBookingDateRange,
} from './booking-tool-utils.js';

export interface BookingServiceReference {
  id: string;
  name: string;
}

export interface BookingSpecialistReference {
  id: string;
  name: string;
}

export interface BookingContext {
  serviceId?: string;
  serviceName?: string;
  needsDate: boolean;
  specialistId?: string;
  specialistName?: string;
  selectedSlot?: true;
  selectedSlotTime?: string;
  dateFrom?: string;
  dateTo?: string;
  groupParticipants?: number;
  alternativeDatesRequested?: true;
  availabilitySearchRequested?: true;
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/ё/g, 'е');
}

export function parseBookingContext(value: unknown): BookingContext | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const serviceId = typeof candidate.serviceId === 'string' ? candidate.serviceId : undefined;
  const serviceName = typeof candidate.serviceName === 'string' ? candidate.serviceName : undefined;
  const specialistId =
    typeof candidate.specialistId === 'string' ? candidate.specialistId : undefined;
  const specialistName =
    typeof candidate.specialistName === 'string' ? candidate.specialistName : undefined;
  if (!serviceId && !serviceName && !specialistId && !specialistName && !candidate.dateFrom)
    return null;
  return {
    ...(serviceId ? { serviceId } : {}),
    ...(serviceName ? { serviceName } : {}),
    needsDate: candidate.needsDate === true,
    ...(specialistId ? { specialistId } : {}),
    ...(specialistName ? { specialistName } : {}),
    ...(typeof candidate.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(candidate.dateFrom)
      ? { dateFrom: candidate.dateFrom }
      : {}),
    ...(typeof candidate.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(candidate.dateTo)
      ? { dateTo: candidate.dateTo }
      : {}),
    ...(candidate.selectedSlot === true ? { selectedSlot: true as const } : {}),
    ...(typeof candidate.selectedSlotTime === 'string'
      ? { selectedSlotTime: candidate.selectedSlotTime }
      : {}),
    ...(Number.isInteger(candidate.groupParticipants) &&
    typeof candidate.groupParticipants === 'number' &&
    candidate.groupParticipants >= 1 &&
    candidate.groupParticipants <= 20
      ? { groupParticipants: candidate.groupParticipants }
      : {}),
    ...(candidate.alternativeDatesRequested === true
      ? { alternativeDatesRequested: true as const }
      : {}),
    ...(candidate.availabilitySearchRequested === true
      ? { availabilitySearchRequested: true as const }
      : {}),
  };
}

interface DateRange {
  dateFrom: string;
  dateTo: string;
}

const monthNames = [
  'янв(?:аря)?|jan(?:uary)?',
  'фев(?:раля)?|feb(?:ruary)?',
  'марта|mar(?:ch)?',
  'апреля|apr(?:il)?',
  'мая|may',
  'июн(?:я)?|jun(?:e)?',
  'июл(?:я)?|jul(?:y)?',
  'авг(?:уста)?|aug(?:ust)?',
  'сен(?:тября)?|sep(?:tember)?',
  'окт(?:ября)?|oct(?:ober)?',
  'ноя(?:бря)?|nov(?:ember)?',
  'дек(?:абря)?|dec(?:ember)?',
];
const weekdays = [
  'sunday|воскресенье',
  'monday|понедельник',
  'tuesday|вторник',
  'wednesday|сред[ау]',
  'thursday|четверг',
  'friday|пятниц[ау]',
  'saturday|суббот[ау]',
];
const namedDatePattern = new RegExp(
  '\\b(\\d{1,2})\\s*(' + monthNames.join('|') + ')(?!\\p{L})(?:\\s+(\\d{4})\\b)?',
  'iu',
);

function resolveSingleVisitorDate(text: string, now: Date, timeZone: string): DateRange | null {
  const today = getZonedDateParts(now, timeZone);
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/u.exec(text);
  const numeric = /(?<![\d.])(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?![\d.])/u.exec(text);
  const named = namedDatePattern.exec(text);
  if (iso || numeric || named) {
    const yearText = iso?.[1] ?? numeric?.[3] ?? named?.[3];
    let year = yearText
      ? Number(yearText) + (yearText.length === 2 ? 2000 : 0)
      : Number(today.dateKey.slice(0, 4));
    const month =
      iso || numeric
        ? Number(iso?.[2] ?? numeric?.[2])
        : monthNames.findIndex((names) =>
            new RegExp('^(?:' + names + ')$', 'iu').test(named![2]!),
          ) + 1;
    const day = Number(iso?.[3] ?? numeric?.[1] ?? named?.[1]);
    const monthDay = String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    if (!yearText && monthDay < today.dateKey.slice(5)) year++;
    const date = year + '-' + monthDay;
    if (year >= 1000 && month >= 1 && month <= 12 && day >= 1 && addDays(date, 0) === date)
      return { dateFrom: date, dateTo: date };
  }

  if (/(?<!\p{L})(?:послезавтра|day after tomorrow)(?!\p{L})/iu.test(text)) {
    const date = addDays(today.dateKey, 2);
    return { dateFrom: date, dateTo: date };
  }
  const relative = resolveRelativeBookingDateRange(text, now, timeZone);
  if (relative) return { dateFrom: relative.dateFrom, dateTo: relative.dateTo };
  const weekday = weekdays.findIndex((names) =>
    new RegExp('(?<!\\p{L})(?:' + names + ')(?!\\p{L})', 'iu').test(text),
  );
  if (weekday < 0 && !/\btonight\b/iu.test(text)) return null;
  const date = addDays(today.dateKey, weekday < 0 ? 0 : (weekday - today.dayOfWeek + 7) % 7);
  return { dateFrom: date, dateTo: date };
}

function resolveVisitorDate(text: string, now: Date, timeZone: string): DateRange | null {
  const endpoints =
    /\b(?:from|between)\s+(.+?)\s+(?:to|and)\s+(.+)|(?<!\p{L})с\s+(.+?)\s+(?:по|до)\s+(.+)/iu.exec(
      text,
    );
  if (endpoints) {
    const start = resolveSingleVisitorDate(endpoints[1] ?? endpoints[3]!, now, timeZone);
    const end = resolveSingleVisitorDate(endpoints[2] ?? endpoints[4]!, now, timeZone);
    if (start && end && start.dateFrom <= end.dateTo) {
      return { dateFrom: start.dateFrom, dateTo: end.dateTo };
    }
  }
  return resolveSingleVisitorDate(text, now, timeZone);
}

function hasAlternativeDateRequest(text: string): boolean {
  return /(?:другой\s+день|другая\s+дата)|(?:какие|другие|ближайшие|следующие)\s+(?:есть\s+)?(?:даты|дни|варианты|слоты)|(?:покажи|провер(?:ь|ить)|посмотр(?:и|еть))\s+(?:другие|ближайшие|следующие)\s+(?:даты|дни|варианты|слоты)|\b(?:what|which|other|next)\s+(?:dates|days|slots|options)\b|\bnext\s+available\b/iu.test(
    text,
  );
}

function specialistNameForms(name: string): string[] {
  const [firstName] = name.trim().split(/\s+/);
  if (!firstName || firstName.length < 2) return [];
  if (/а$/iu.test(firstName)) {
    const stem = firstName.slice(0, -1);
    return [firstName, `${stem}ы`, `${stem}е`, `${stem}у`, `${stem}ой`];
  }
  if (/я$/iu.test(firstName)) {
    const stem = firstName.slice(0, -1);
    return [firstName, `${stem}и`, `${stem}е`, `${stem}ю`, `${stem}ей`];
  }
  return [firstName];
}

function findMentionedSpecialist(
  text: string,
  specialists: BookingSpecialistReference[],
): BookingSpecialistReference | undefined {
  const normalizedText = ` ${normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const matches = specialists.filter((specialist) => {
    const fullName = normalize(specialist.name).replace(/[^\p{L}\p{N}]+/gu, ' ');
    return [fullName, ...specialistNameForms(specialist.name).map(normalize)].some(
      (candidate) => candidate.length >= 2 && normalizedText.includes(` ${candidate} `),
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function extractBookingTime(text: string): string | null {
  const match = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/.exec(text);
  if (!match) return null;
  const [hour, minute] = match[0].split(':').map(Number);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function extractConfirmedGroupParticipants(text: string): number | undefined {
  const count =
    /(?<![\p{L}\d])(\d{1,2})\s*(?:человека?|участник\p{L}*|people|participants?)(?!\p{L})/iu.exec(
      text,
    ) ?? /^(?:нас|we are)\s+(\d{1,2})[.!]?$/iu.exec(text.trim());
  if (count) {
    const participants = Number(count[1]);
    if (participants >= 1 && participants <= 20) return participants;
  }
  if (
    /(?:только\s+(?:я|для\s+себя|себя)|один\s+человек|only\s+(?:me|myself)|just\s+me)|^\s*1\s*$/iu.test(
      text,
    )
  )
    return 1;
  return undefined;
}

export function deriveBookingContext(
  currentValue: unknown,
  visitorText: string,
  services: BookingServiceReference[],
  specialists: BookingSpecialistReference[],
  now: Date,
  timeZone: string,
): BookingContext | null {
  const current = parseBookingContext(currentValue);
  const hasPhone = /(?:\+\d[\d ().-]{6,}\d|\b\d{10,})\b/u.test(visitorText);
  const selectionText = hasPhone ? '' : visitorText;
  const normalizedText = normalize(selectionText);
  const service = services
    .filter(({ name }) => normalizedText.includes(normalize(name)))
    .sort((left, right) => right.name.length - left.name.length)[0];
  const specialist = findMentionedSpecialist(selectionText, specialists);
  const range = resolveVisitorDate(visitorText, now, timeZone);
  const alternative = !range && hasAlternativeDateRequest(visitorText);
  if (!current && !service && !specialist && !range) return null;

  const serviceChanged = Boolean(service && current?.serviceId !== service.id);
  const specialistChanged = Boolean(
    specialist && current?.specialistId && current.specialistId !== specialist.id,
  );
  const reset = serviceChanged || specialistChanged;
  const context: BookingContext = {
    ...current,
    needsDate: !range && !alternative && (reset || current?.needsDate === true),
  };
  delete context.alternativeDatesRequested;
  delete context.availabilitySearchRequested;
  if (reset || range || alternative) {
    delete context.selectedSlot;
    delete context.selectedSlotTime;
  }
  if (reset || alternative) {
    delete context.dateFrom;
    delete context.dateTo;
  }
  if (reset) delete context.groupParticipants;

  if (serviceChanged && current?.serviceId && !specialist) {
    delete context.specialistId;
    delete context.specialistName;
  }
  if (specialistChanged && !service) {
    delete context.serviceId;
    delete context.serviceName;
  }
  if (service) {
    context.serviceId = service.id;
    context.serviceName = service.name;
  }
  if (specialist) {
    context.specialistId = specialist.id;
    context.specialistName = specialist.name;
  }
  if (range) Object.assign(context, range);
  const time = extractBookingTime(visitorText);
  const checkingAvailability =
    /(?:какие|покаж\p{L}*|провер\p{L}*|найди|есть(?: ли)?)\s+.{0,30}(?:слот|время)|\b(?:show|check|list|is|are|which|what)\b.{0,35}\b(?:availab\w+|slots|times)\b/iu.test(
      visitorText,
    );
  if (checkingAvailability) {
    delete context.selectedSlot;
    delete context.selectedSlotTime;
  }
  if (time && context.dateFrom && context.dateFrom === context.dateTo && !checkingAvailability) {
    context.selectedSlot = true;
    context.selectedSlotTime = time;
  }
  if (alternative) context.alternativeDatesRequested = true;
  if (range && !context.selectedSlot) context.availabilitySearchRequested = true;
  const participants = extractConfirmedGroupParticipants(visitorText);
  if (participants !== undefined) context.groupParticipants = participants;
  return context;
}

export function buildBookingStateContext(context: BookingContext | null): string | null {
  if (!context) return null;

  const selection = [
    context.serviceName
      ? `The selected service is "${context.serviceName}" (service_id=${context.serviceId}).`
      : 'No service has been selected yet.',
    context.specialistId && context.specialistName
      ? `The selected specialist is "${context.specialistName}" (specialist_id=${context.specialistId}).`
      : 'No specialist has been selected yet.',
  ];
  const instructions = [
    'This is authoritative server-side booking state. Keep this service and specialist unless the latest visitor message explicitly names a different one.',
    'Do not ask the visitor to confirm this service or their wish to search for slots again.',
  ];
  if (context.selectedSlot && context.dateFrom && context.selectedSlotTime) {
    instructions.push(
      `The visitor selected the exact local slot ${context.dateFrom} ${context.selectedSlotTime}. Use this value as starts_at after collecting the required details.`,
    );
  }
  if (context.groupParticipants !== undefined) {
    instructions.push(
      `The visitor confirmed ${context.groupParticipants} group participant(s). Pass group_participants=${context.groupParticipants} when booking a group service.`,
    );
  }
  if (context.alternativeDatesRequested && context.serviceId) {
    instructions.push(
      'The visitor is asking for other available dates. Call find_available_slots now with the selected service_id and, when present, specialist_id plus search_next_available=true. Do not ask a clarifying question first.',
    );
  } else if (context.availabilitySearchRequested && context.serviceId) {
    instructions.push(
      'The latest visitor message includes the date or date range to check. Call find_available_slots now with the selected service_id and, when present, specialist_id. Do not ask the visitor to confirm the service first.',
    );
  }

  return `## Booking state\n\n${selection.join(' ')}\n${instructions.join(' ')}`;
}

function usesRussianLanguage(text: string): boolean {
  return /\p{Script=Cyrillic}/u.test(text) || /^(?:ru|be|uk)(?:[-_]|$)/iu.test(text.trim());
}

function usesEnglishLanguage(text: string): boolean {
  return /[a-z]/iu.test(text);
}

export function buildBookingDateQuestion(
  serviceName: string | undefined,
  visitorText: string,
  conversationLanguage = '',
): string {
  const useRussian = usesRussianLanguage(visitorText)
    ? true
    : usesEnglishLanguage(visitorText)
      ? false
      : usesRussianLanguage(conversationLanguage);

  if (useRussian) {
    return serviceName
      ? `Для записи на «${serviceName}» укажите, пожалуйста, дату.`
      : 'Укажите, пожалуйста, дату записи.';
  }
  return serviceName
    ? `Please tell me which date you would like for ${serviceName}.`
    : 'Please tell me which date you would like.';
}

export function needsBookingSlotHistory(value: unknown): boolean {
  const context = parseBookingContext(value);
  return Boolean(context?.selectedSlot && !context.dateFrom);
}

function restoreBookingSlot(
  value: unknown,
  history: { content: string; createdAt: Date }[],
  timeZone: string,
): BookingContext | null {
  const context = parseBookingContext(value);
  if (!context?.selectedSlot || context.dateFrom) return context;
  for (const message of history) {
    const range = resolveVisitorDate(message.content, message.createdAt, timeZone);
    if (!range) continue;
    const time = extractBookingTime(message.content);
    if (
      time &&
      (!context.selectedSlotTime || context.selectedSlotTime === time) &&
      range.dateFrom === range.dateTo
    ) {
      return { ...context, ...range, selectedSlotTime: time };
    }
    break;
  }
  return context;
}

export function prepareBookingTurn(
  current: unknown,
  visitorText: string,
  services: BookingServiceReference[],
  specialists: BookingSpecialistReference[],
  now: Date,
  timeZone: string,
  language: string,
  visitorHistory: { content: string; createdAt: Date }[],
) {
  const restored = restoreBookingSlot(current, visitorHistory, timeZone);
  const context = deriveBookingContext(restored, visitorText, services, specialists, now, timeZone);
  return {
    context,
    question: context?.needsDate
      ? buildBookingDateQuestion(context.serviceName, visitorText, language)
      : null,
    modelContext: buildBookingStateContext(context),
  };
}

export interface BookingSelection {
  serviceId?: string | undefined;
  serviceName?: string | undefined;
  specialistId?: string | undefined;
  specialistName?: string | undefined;
}

interface BookingDialogueError {
  error: string;
  instruction: string;
}

export function normalizeBookingLookup(value: string): string {
  return normalize(value)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function applyBookingSelection(
  selection: BookingSelection,
  context?: BookingContext | null,
): BookingSelection | BookingDialogueError {
  if (!context) return selection;
  const conflicts = (supplied?: string, selected?: string) =>
    Boolean(
      supplied && selected && normalizeBookingLookup(supplied) !== normalizeBookingLookup(selected),
    );
  if (
    (selection.serviceId && context.serviceId && selection.serviceId !== context.serviceId) ||
    conflicts(selection.serviceName, context.serviceName)
  ) {
    return {
      error: 'SELECTED_SERVICE_MISMATCH',
      instruction: `The visitor has already selected "${context.serviceName ?? context.serviceId}". Keep that exact service and search for slots unless the visitor explicitly names a different one.`,
    };
  }
  const specialistNameMismatch =
    !selection.specialistId &&
    selection.specialistName &&
    context.specialistName &&
    !findMentionedSpecialist(selection.specialistName, [
      { id: context.specialistId ?? '', name: context.specialistName },
    ]);
  if (
    (selection.specialistId &&
      context.specialistId &&
      selection.specialistId !== context.specialistId) ||
    specialistNameMismatch
  ) {
    return {
      error: 'SELECTED_SPECIALIST_MISMATCH',
      instruction: `The visitor has already selected "${context.specialistName ?? context.specialistId}". Keep that exact specialist and search for slots unless the visitor explicitly names a different one.`,
    };
  }
  if (context.needsDate) {
    return {
      error: 'DATE_REQUIRED_FOR_NEW_SERVICE',
      instruction:
        'Ask which date the visitor wants before requesting contacts, participants, availability, or creating an appointment.',
    };
  }
  return {
    serviceId: context.serviceId ?? selection.serviceId,
    serviceName: context.serviceName ?? selection.serviceName,
    specialistId: context.specialistId ?? selection.specialistId,
    specialistName: context.specialistName ?? selection.specialistName,
  };
}

export function resolveBookingSearch(
  requested: DateRange & { searchNextAvailable: boolean; relativeDate: string },
  context: BookingContext | null | undefined,
  visitorText: string | undefined,
  now: Date,
  timeZone: string,
) {
  const visitorRange = visitorText ? resolveVisitorDate(visitorText, now, timeZone) : null;
  const searchNextAvailable =
    context?.alternativeDatesRequested === true ||
    (!visitorRange && !context?.dateFrom && requested.searchNextAvailable);
  if (searchNextAvailable) {
    const tomorrow = addDays(getZonedDateParts(now, timeZone).dateKey, 1);
    return {
      dateFrom: tomorrow,
      dateTo: addDays(tomorrow, 13),
      searchNextAvailable,
      relativeKind: null,
    };
  }
  const relative =
    resolveRelativeBookingDateRange(visitorText ?? '', now, timeZone) ??
    resolveRelativeBookingDateRange(requested.relativeDate, now, timeZone);
  const range =
    context?.dateFrom && context.dateTo
      ? { dateFrom: context.dateFrom, dateTo: context.dateTo }
      : (visitorRange ?? relative ?? requested);
  return {
    dateFrom: range.dateFrom,
    dateTo: range.dateTo,
    searchNextAvailable,
    relativeKind:
      relative?.dateFrom === range.dateFrom && relative.dateTo === range.dateTo
        ? relative.kind
        : null,
  };
}

export function resolveBookingStart(
  requestedStart: string,
  context: BookingContext | null | undefined,
  visitorText: string | undefined,
  now: Date,
  timeZone: string,
  parseDateTime: (value: string, timeZone: string) => Date,
): Date | BookingDialogueError | { success: false; error: string } {
  const selection =
    context ??
    (visitorText ? deriveBookingContext(null, visitorText, [], [], now, timeZone) : null);
  const date = selection?.selectedSlot ? selection.dateFrom : undefined;
  const time = selection?.selectedSlotTime;
  const selectedStart = date && time ? parseDateTime(date + ' ' + time, timeZone) : null;
  if (visitorText !== undefined && !selectedStart) {
    return {
      error: 'EXPLICIT_SLOT_SELECTION_REQUIRED',
      instruction: 'Ask the visitor to choose one exact date and time from the available slots.',
    };
  }
  const startsAt = parseDateTime(requestedStart, timeZone);
  if (isNaN(startsAt.getTime())) return { success: false, error: 'Invalid starts_at datetime' };
  if (selectedStart && selectedStart.getTime() !== startsAt.getTime()) {
    return {
      error: 'SELECTED_SLOT_TIME_MISMATCH',
      instruction:
        'Use the exact date and time the visitor selected, or ask them to choose a slot again.',
    };
  }
  return startsAt;
}

export function resolveBookingParticipants(
  context: BookingContext | null | undefined,
  requested: unknown,
) {
  const value = context?.groupParticipants ?? requested;
  return { specified: value !== undefined, count: Number(value ?? 1) };
}
