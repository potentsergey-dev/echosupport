import { describe, expect, it } from 'vitest';
import {
  applyBookingSelection,
  buildBookingDateQuestion,
  deriveBookingContext,
} from '../services/booking-context.js';

const now = new Date('2030-07-31T22:00:00Z');
const timeZone = 'Europe/Minsk';
const services = [
  { id: 'dimensional', name: 'Dimensional color' },
  { id: 'face-practice', name: 'Face practice' },
  { id: 'signature-cut', name: 'Signature cut' },
];

describe('booking context', () => {
  it('remembers a confirmed single participant while collecting booking details', () => {
    const selected = {
      serviceId: 'face-practice',
      serviceName: 'Face practice',
      needsDate: false,
      selectedSlot: true as const,
      selectedSlotTime: '09:00',
    };

    const confirmed = deriveBookingContext(
      selected,
      'Только для себя',
      services,
      [],
      now,
      timeZone,
    );

    expect(confirmed).toEqual({ ...selected, groupParticipants: 1 });
    expect(
      deriveBookingContext(confirmed, 'Сергей +375290000004', services, [], now, timeZone),
    ).toEqual(confirmed);
  });
  it('uses the saved specialist when the tool supplies an inflected name', () => {
    const saved = { needsDate: false, specialistId: 'eva', specialistName: 'Ева Король' };
    expect(applyBookingSelection({ specialistName: 'Еве' }, saved)).toMatchObject({
      specialistId: 'eva',
    });
    expect(applyBookingSelection({ specialistName: 'Анна' }, saved)).toMatchObject({
      error: 'SELECTED_SPECIALIST_MISMATCH',
    });
  });
  it('builds a direct date question in the visitor language', () => {
    expect(buildBookingDateQuestion('Face practice', 'Хочу Face practice')).toContain(
      'укажите, пожалуйста, дату',
    );
    expect(buildBookingDateQuestion('Face practice', 'I want Face practice')).toContain(
      'which date',
    );
  });
  it('keeps the conversation language for a numeric date clarification', () => {
    expect(
      buildBookingDateQuestion('Face practice', '07.08', 'Для записи укажите дату.'),
    ).toContain('укажите, пожалуйста, дату');
  });

  it.each([
    ['7 авг', '2030-08-07'],
    ['07.08', '2030-08-07'],
    ['07.08.2030', '2030-08-07'],
    ['послезавтра', '2030-08-03'],
    ['next week', '2030-08-05'],
  ])('resolves %s in the business calendar', (date, dateFrom) => {
    expect(deriveBookingContext(null, date, [], [], now, timeZone)).toMatchObject({ dateFrom });
  });
});
