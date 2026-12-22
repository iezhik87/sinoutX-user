import { calendarLoad } from '../packages/frontend/src/lib/calendarLoad.js'
import assert from 'node:assert/strict'
import { occurrenceAt, nextOccurrence, recurringDates, wallDate, shiftedEventEnd, taskStatus, isOpenTask } from '../packages/backend/src/lib/planning.js'
import { localDateTime, savedDate } from '../packages/frontend/src/lib/planning.js'
const d = (s: string) => new Date(s)
const jan = d('2026-01-31T09:00:00Z')
assert.equal(occurrenceAt(jan, 'monthly', 1).toISOString(), '2026-02-28T09:00:00.000Z')
assert.equal(occurrenceAt(jan, 'monthly', 2).toISOString(), '2026-03-31T09:00:00.000Z')
assert.equal(nextOccurrence(jan, 'monthly', d('2026-02-28T09:00Z')).toISOString(), '2026-03-31T09:00:00.000Z')
const leap = d('2024-02-29T09:00Z')
assert.equal(occurrenceAt(leap, 'yearly', 1).toISOString(), '2025-02-28T09:00:00.000Z')
assert.equal(occurrenceAt(leap, 'yearly', 4).toISOString(), '2028-02-29T09:00:00.000Z')
assert.equal(nextOccurrence(d('2026-12-11T09:00Z'), 'weekdays').toISOString(), '2026-12-14T09:00:00.000Z')
assert.equal(occurrenceAt(d('2026-12-12T09:00Z'), 'weekdays', 6).toISOString(), '2026-12-21T09:00:00.000Z')
const spring = d('2026-03-28T08:00Z'), zone = 'Europe/Berlin'
assert.equal(occurrenceAt(spring, 'daily', 1, zone).toISOString(), '2026-03-29T07:00:00.000Z')
assert.equal(wallDate(occurrenceAt(d('2026-10-24T07:00Z'), 'daily', 1, zone), zone).getUTCHours(), 9)
const gap = occurrenceAt(d('2026-03-28T01:30Z'), 'daily', 1, zone)
assert.equal(wallDate(gap, zone).getUTCHours(), 3)
assert.equal(shiftedEventEnd(d('2026-03-28T23:00Z'), d('2026-03-29T22:00Z'), d('2026-03-29T22:00Z'), true, zone)?.toISOString(), '2026-03-30T22:00:00.000Z')
const dates = recurringDates(d('1990-01-31T09:00Z'), 'monthly', d('2026-01-01Z'), d('2027-01-01Z'))
assert.equal(dates.length, 12)
assert.equal(dates[1].toISOString().slice(0, 10), '2026-02-28')
assert.equal(dates[2].toISOString().slice(0, 10), '2026-03-31')
assert.equal(taskStatus('IN_REVIEW'), 'REVIEW')
assert.equal(taskStatus('oops'), undefined)
assert.equal(isOpenTask('DONE'), false)
assert.equal(isOpenTask('CANCELLED'), false)
assert.equal(isOpenTask('REVIEW'), true)
const precise = '2026-12-13T08:17:32.123Z'
assert.equal(savedDate(localDateTime(precise), precise), precise)
assert.equal(savedDate('', precise), null)
console.log('PASS recurrence: month-end, leap years, weekdays, DST/gaps, long history, all-day duration; statuses and lossless date editing')

const slot=(start:number,end:number)=>({kind:'event' as const,allDay:false,
  startAt:new Date(Date.UTC(2026,11,1,start)).toISOString(),endAt:new Date(Date.UTC(2026,11,1,end)).toISOString()})
const visible={from:slot(9,10).startAt,to:slot(9,14).endAt}
assert.deepEqual(calendarLoad([
  slot(8,11),slot(10,12),slot(10,11),slot(12,13),{...slot(9,14),allDay:true},
  {...slot(9,14),kind:'reminder'},{...slot(9,14),kind:'task'},
  {...slot(9,14),kind:'task',status:'DONE'},{...slot(9,14),kind:'task',status:'CANCELLED'},
  {...slot(9,14),endAt:null},
],visible),{tasks:1,events:6,busy:240,overlap:60})
assert.deepEqual(calendarLoad([slot(12,15),slot(13,16)],visible),{tasks:0,events:2,busy:120,overlap:60})
console.log('PASS visible workload, overlapping and adjacent intervals, day events, reminders and task status')
