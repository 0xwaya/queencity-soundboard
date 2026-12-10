import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")
    .replace(/^import \{ createClient \} from .*;\n/m, "")
    .replace(/export default \{ fetch: handler \};/, "globalThis.sync = { fetchTicketmasterEvents, selectEligibleEvents, pickHeroImage, resolveEventSchedule, chooseScheduleDescription, applyScheduleDescription };");

function loadSync(fetch) {
    const context = { Deno: { env: { get: () => "test-key" } }, fetch, URL, URLSearchParams, Date, console };
    runInNewContext(stripTypeScriptTypes(source), context);
    return context.sync;
}

function show(name, venue, date, rank, id = name) {
    return {
        event: {
            id,
            name,
            url: "https://www.ticketmaster.com/event/test",
            dates: { start: { dateTime: date }, status: { code: "onsale" } },
            classifications: [{ segment: { name: "Music" }, genre: { name: "Rock" } }],
            _embedded: { venues: [{ name: venue }] },
        },
        category: "rock",
        relevanceRank: rank,
    };
}

test("music pages and the Ludlow venue search reach beyond the first result page", async () => {
    const queries = [];
    const { fetchTicketmasterEvents } = loadSync(async (url) => {
        const request = new URL(url);
        queries.push(request.searchParams);
        if (request.pathname.endsWith("venues.json")) {
            return { ok: true, json: async () => ({ _embedded: { venues: [{ id: "ludlow-id", name: "The Ludlow Garage", city: { name: "Cincinnati" }, state: { stateCode: "OH" } }] } }) };
        }
        const page = Number(request.searchParams.get("page"));
        const venueId = request.searchParams.get("venueId");
        const event = show(venueId ? "Ludlow show" : `Show ${page}`, venueId ? "The Ludlow Garage" : "Other venue", "2026-10-01T20:00:00Z", page + 1, venueId ? "ludlow" : `page-${page}`);
        return { ok: true, json: async () => ({ page: { totalPages: venueId ? 1 : 2 }, _embedded: { events: [event.event] } }) };
    });

    const result = await fetchTicketmasterEvents();
    assert.equal(queries.filter((query) => query.get("classificationName") === "Music" && !query.has("venueId")).length, 2);
    assert.ok(queries.some((query) => query.get("venueId") === "ludlow-id" && query.get("startDateTime")));
    assert.ok(result.events.some(({ event }) => event.id === "ludlow"));
});

test("selection keeps the earliest showing and distributes music across venues", () => {
    const { selectEligibleEvents } = loadSync(() => { throw new Error("unexpected request"); });
    const candidates = [
        show("Same act", "Ludlow Garage", "2026-10-03T20:00:00Z", 2, "late"),
        show("Same act", "The Ludlow Garage", "2026-10-01T20:00:00Z", 1, "early"),
        ...Array.from({ length: 7 }, (_, index) => show(`Ludlow ${index}`, "Ludlow Garage", `2026-10-${String(index + 4).padStart(2, "0")}T20:00:00Z`, index + 3)),
        show("NKY act", "Southgate House Revival", "2026-10-12T20:00:00Z", 12),
    ];
    const result = selectEligibleEvents(candidates, Date.parse("2026-09-30T00:00:00Z"));
    const ids = Array.from(result.events, ({ event }) => event.id);
    assert.ok(ids.includes("early") && !ids.includes("late") && ids.includes("NKY act"));
    assert.equal(result.skipped.duplicateShow, 1);
    assert.equal(result.skipped.overVenueLimit, 2);
});

test("date-first selection fills the music limit across genres", () => {
    const { selectEligibleEvents } = loadSync(() => { throw new Error("unexpected request"); });
    const genres = ["rock", "jazz", "pop", "edm"];
    const candidates = Array.from({ length: 100 }, (_, index) => {
        const candidate = show(`Act ${index}`, `Venue ${index}`, new Date(Date.parse("2026-10-01T20:00:00Z") + index * 3600000).toISOString(), index + 1);
        candidate.category = genres[index % genres.length];
        return candidate;
    });
    const result = selectEligibleEvents(candidates, Date.parse("2026-09-30T00:00:00Z"));
    assert.equal(result.events.length, 80);
    assert.equal(result.skipped.overMusicLimit, 20);
    assert.deepEqual(JSON.parse(JSON.stringify(result.categoryCounts)), { rock: 20, jazz: 20, pop: 20, edm: 20 });
});

test("selection drops add-on listings and second listings for the same venue and start time", () => {
    const { selectEligibleEvents } = loadSync(() => { throw new Error("unexpected request"); });
    const sports = (name, date, rank, id) => {
        const candidate = show(name, "Paycor Stadium", date, rank, id);
        candidate.event.classifications = [{ segment: { name: "Sports" } }];
        candidate.category = "sports";
        return candidate;
    };
    const candidates = [
        sports("USMNT v Haiti", "2026-11-18T00:00:00Z", 1, "a"),
        sports("USMNT v TBD", "2026-11-18T00:00:00Z", 2, "b"),
        sports("Bengals Parking Pass", "2026-11-19T00:00:00Z", 3, "c"),
        ...Array.from({ length: 15 }, (_, index) => sports(`Game ${index}`, `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00Z`, index + 4, `g${index}`)),
    ];
    const result = selectEligibleEvents(candidates, Date.parse("2026-10-01T00:00:00Z"));
    const names = result.events.map(({ event }) => event.name);
    assert.ok(names.includes("USMNT v Haiti"));
    assert.ok(!names.includes("USMNT v TBD"));
    assert.ok(!names.includes("Bengals Parking Pass"));
    assert.equal(result.skipped.sameVenueAndTime, 1);
    assert.equal(result.skipped.addOnListing, 1);
    // More than the old ten-per-category cap now fits.
    assert.equal(names.length, 16);
});

test("hero image is a card-sized 16:9 asset instead of the giant source file", () => {
    const { pickHeroImage } = loadSync(async () => ({ ok: true, json: async () => ({}) }));
    const image = (name, ratio, width, extra = {}) => ({ url: `https://s1.ticketm.net/dam/a/${name}.jpg`, ratio, width, ...extra });
    const images = [
        image("source", "16_9", 2426),
        image("large", "16_9", 2048),
        image("retina", "16_9", 1024),
        image("portrait", "16_9", 640),
        image("small", "16_9", 305),
        image("square", "1_1", 1024),
        image("fallback", "16_9", 1024, { fallback: true }),
    ];
    assert.equal(pickHeroImage(images), "https://s1.ticketm.net/dam/a/retina.jpg");
    assert.equal(pickHeroImage([image("source", "16_9", 2426), image("large", "16_9", 2048)]), "https://s1.ticketm.net/dam/a/large.jpg");
    assert.equal(pickHeroImage([image("tiny", "16_9", 305), image("square", "3_2", 500)]), "https://s1.ticketm.net/dam/a/square.jpg");
    assert.equal(pickHeroImage([image("fallback", "16_9", 1024, { fallback: true })]), null);
    assert.equal(pickHeroImage(undefined), null);
});

test("schedule prefers the announced show time over Ticketmaster's doors-time start", () => {
    const { resolveEventSchedule } = loadSync(() => { throw new Error("unexpected request"); });
    const schedule = resolveEventSchedule({
        id: "x",
        name: "Doors act",
        pleaseNote: "7:00 PM doors / 8:00 PM show",
        dates: { timezone: "America/New_York", start: { dateTime: "2026-10-01T23:00:00Z", localDate: "2026-10-01" } },
    });
    assert.equal(schedule.doorsLabel, "7:00 PM");
    assert.equal(schedule.showLabel, "8:00 PM");
    assert.equal(schedule.eventDate, "2026-10-02T00:00:00.000Z");
    assert.equal(schedule.description, "Doors 7:00 PM \u00b7 Show 8:00 PM ET");
});

test("schedule infers doors from dates.access and falls back to Ticketmaster's start", () => {
    const { resolveEventSchedule } = loadSync(() => { throw new Error("unexpected request"); });
    const inferred = resolveEventSchedule({
        id: "x",
        name: "Access window",
        dates: { start: { dateTime: "2026-12-01T01:00:00Z" }, access: { startDateTime: "2026-11-30T23:30:00Z" } },
    });
    assert.equal(inferred.doorsLabel, "6:30 PM");
    assert.equal(inferred.showLabel, "8:00 PM");
    assert.equal(inferred.eventDate, "2026-12-01T01:00:00.000Z");

    const plain = resolveEventSchedule({ id: "y", name: "No notes", dates: { start: { dateTime: "2026-10-01T23:00:00Z" } } });
    assert.equal(plain.description, null);
    assert.equal(plain.eventDate, "2026-10-01T23:00:00.000Z");
    assert.equal(plain.timeZone, "America/New_York");
});

test("a normal evening dates.access show stays on that evening", () => {
    const { resolveEventSchedule } = loadSync(() => { throw new Error("unexpected request"); });
    // 7:00 PM doors, 8:30 PM show, America/New_York (EST in December). localDate is the
    // venue date of the start instant; dateTime is that same instant in UTC.
    const schedule = resolveEventSchedule({
        id: "evening",
        name: "Evening bill",
        dates: {
            timezone: "America/New_York",
            start: { dateTime: "2026-12-12T01:30:00Z", localDate: "2026-12-11", localTime: "20:30:00" },
            access: { startDateTime: "2026-12-12T00:00:00Z" },
        },
    });
    assert.equal(schedule.doorsLabel, "7:00 PM");
    assert.equal(schedule.showLabel, "8:30 PM");
    assert.equal(schedule.eventDate, "2026-12-12T01:30:00.000Z");
    assert.equal(schedule.description, "Doors 7:00 PM \u00b7 Show 8:30 PM ET");
});

test("an overnight dates.access show stays on the morning after doors", () => {
    const { resolveEventSchedule, selectEligibleEvents } = loadSync(() => { throw new Error("unexpected request"); });
    // Doors Friday 11:00 PM EST, show Saturday 12:30 AM EST. start.localDate/localTime/dateTime
    // are that Saturday morning; access.startDateTime is the Friday night door.
    const overnight = {
        id: "late",
        name: "Late bill",
        dates: {
            timezone: "America/New_York",
            start: { dateTime: "2026-12-12T05:30:00Z", localDate: "2026-12-12", localTime: "00:30:00" },
            access: { startDateTime: "2026-12-12T04:00:00Z" },
        },
    };
    const schedule = resolveEventSchedule(overnight);
    assert.equal(schedule.doorsLabel, "11:00 PM");
    assert.equal(schedule.showLabel, "12:30 AM");
    assert.equal(schedule.eventDate, "2026-12-12T05:30:00.000Z");
    assert.equal(schedule.description, "Doors 11:00 PM \u00b7 Show 12:30 AM ET");

    const derived = resolveEventSchedule({
        id: "late-derived",
        name: "Late bill",
        dates: {
            timezone: "America/New_York",
            start: { dateTime: "2026-12-12T05:30:00Z" },
            access: { startDateTime: "2026-12-12T04:00:00Z" },
        },
    });
    assert.equal(derived.eventDate, "2026-12-12T05:30:00.000Z");

    const late = show("Late bill", "Bogart's", "2026-12-12T05:30:00Z", 1, "late");
    late.event.dates.timezone = "America/New_York";
    late.event.dates.start.localDate = "2026-12-12";
    late.event.dates.start.localTime = "00:30:00";
    late.event.dates.access = { startDateTime: "2026-12-12T04:00:00Z" };
    const sameSlot = show("Late bill copy", "Bogart's", "2026-12-12T05:30:00Z", 2, "copy");
    sameSlot.event.dates.timezone = "America/New_York";
    sameSlot.event.dates.access = { startDateTime: "2026-12-12T04:00:00Z" };
    // A different listing at the instant the bug would use (Sunday 12:30 AM).
    const nextMorning = show("Next listing", "Bogart's", "2026-12-13T05:30:00Z", 3, "next");
    const result = selectEligibleEvents([late, sameSlot, nextMorning], Date.parse("2026-12-01T00:00:00Z"));
    assert.equal(result.events.map(({ event }) => event.id).join(","), "late,next");
    assert.equal(result.skipped.sameVenueAndTime, 1);
});

test("an overnight show parsed from notes lands the morning after the doors date", () => {
    const { resolveEventSchedule } = loadSync(() => { throw new Error("unexpected request"); });
    // Notes name the show, and start is the doors instant (Friday 11:00 PM EST).
    const fromDoorsStart = resolveEventSchedule({
        id: "notes-doors",
        name: "Notes late",
        pleaseNote: "11:00 PM doors / 12:30 AM show",
        dates: {
            timezone: "America/New_York",
            start: { dateTime: "2026-12-12T04:00:00Z", localDate: "2026-12-11", localTime: "23:00:00" },
        },
    });
    assert.equal(fromDoorsStart.doorsLabel, "11:00 PM");
    assert.equal(fromDoorsStart.showLabel, "12:30 AM");
    assert.equal(fromDoorsStart.eventDate, "2026-12-12T05:30:00.000Z");
    assert.equal(fromDoorsStart.description, "Doors 11:00 PM \u00b7 Show 12:30 AM ET");

    // When start.dateTime is already Saturday 12:30 AM, the notes must not push it another day.
    const alreadyShow = resolveEventSchedule({
        id: "notes-show",
        name: "Notes late",
        info: "Doors at 11:00 PM. Show at 12:30 AM.",
        dates: {
            timezone: "America/New_York",
            start: { dateTime: "2026-12-12T05:30:00Z", localDate: "2026-12-12", localTime: "00:30:00" },
        },
    });
    assert.equal(alreadyShow.doorsLabel, "11:00 PM");
    assert.equal(alreadyShow.showLabel, "12:30 AM");
    assert.equal(alreadyShow.eventDate, "2026-12-12T05:30:00.000Z");
});

test("an unparsable start dateTime falls back to the local date and time", () => {
    const { resolveEventSchedule, selectEligibleEvents } = loadSync(() => { throw new Error("unexpected request"); });
    const schedule = resolveEventSchedule({
        id: "bad",
        name: "Bad instant",
        dates: {
            timezone: "America/New_York",
            start: { dateTime: "not-a-date", localDate: "2026-12-11", localTime: "20:30:00" },
        },
    });
    assert.equal(schedule.eventDate, "2026-12-12T01:30:00.000Z");
    assert.equal(schedule.description, null);

    const bad = show("Bad instant", "Bogart's", "not-a-date", 1, "bad");
    bad.event.dates.start.localDate = "2026-12-11";
    bad.event.dates.start.localTime = "20:30:00";
    const good = show("Good bill", "Southgate House", "2026-12-13T01:30:00Z", 2, "good");
    const result = selectEligibleEvents([bad, good], Date.parse("2026-12-01T00:00:00Z"));
    assert.equal(result.events.map(({ event }) => event.id).join(","), "bad,good");
    assert.equal(result.skipped.notFuture, 0);
});

test("stale generated schedule descriptions are cleared and other notes are kept", () => {
    const { chooseScheduleDescription, applyScheduleDescription } = loadSync(() => { throw new Error("unexpected request"); });
    const generated = "Doors 7:00 PM \u00b7 Show 8:00 PM ET";
    const written = (generatedDescription, existing) => {
        const row = { title: "Show" };
        applyScheduleDescription(row, generatedDescription, existing);
        return row;
    };

    assert.equal(chooseScheduleDescription(null, generated), null);
    assert.deepEqual(written(null, generated), { title: "Show", description: null });
    assert.deepEqual(written(null, "Doors 11:00 PM"), { title: "Show", description: null });
    assert.deepEqual(written(null, "Show 12:30 AM ET"), { title: "Show", description: null });

    const human = "All ages. The bar is 21+.";
    assert.equal(chooseScheduleDescription(null, human), undefined);
    assert.deepEqual(written(null, human), { title: "Show" });
    assert.deepEqual(written(null, "Doors 7:00 PM \u00b7 Show 8:00 PM ET. Bring a jacket."), { title: "Show" });

    const rescheduled = "Rescheduled to Friday. Doors 7:00 PM \u00b7 Show 8:00 PM ET";
    assert.equal(chooseScheduleDescription(null, rescheduled), rescheduled);
    assert.equal(chooseScheduleDescription("Doors 8:00 PM \u00b7 Show 9:00 PM ET", rescheduled), rescheduled);
    assert.deepEqual(written(null, rescheduled), { title: "Show", description: rescheduled });

    const fresh = "Doors 8:00 PM \u00b7 Show 9:00 PM ET";
    assert.equal(chooseScheduleDescription(fresh, generated), fresh);
    assert.equal(written(fresh, generated).description, fresh);
});
