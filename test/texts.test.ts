import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { languages } from "../app/words.js";
import { textsFor } from "../lang/index.ts";

const shape = (value: unknown): unknown => {
  if (typeof value === "function") return "function";
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape((value as Record<string, unknown>)[key])]));
  return typeof value;
};

test("every text exists in both languages and english has no russian letters", () => {
  const src = readFileSync(join(import.meta.dirname, "../lang/en.ts"), "utf8");
  assert.doesNotMatch(src, /[А-Яа-яЁё]/);
  const en = textsFor("en");
  const ru = textsFor("ru");
  assert.deepEqual(shape(en), shape(ru));
  assert.equal(ru.keepAnswer, "Ответ в силе");
  assert.equal(ru.noBoards, "Досок пока нет.");
  assert.equal(ru.sections.need, "Ждёт тебя");
  assert.equal(en.sections.need, "Needs you");
  assert.equal(en.sections.now, "Now");
  assert.equal(en.sections.done, "Done");
  assert.equal(en.sections.found, "Found");
  assert.equal(en.sections.next, "Next");
  assert.equal(ru.rules.updated, "Доска обновлена.");
  assert.equal(en.rules.updated, "Board updated.");
  assert.equal(en.rules.opening, "Board");
  assert.equal(ru.rules.opening, "Доска");
  assert.equal(en.sendAnswers(1), "Send 1 answer from the board");
  assert.equal(en.sendAnswers(2), "Send 2 answers from the board");
  assert.equal(ru.sendAnswers(1), "Отправить 1 ответ с доски");
  assert.equal(ru.sendAnswers(2), "Отправить 2 ответа с доски");
  assert.equal(ru.sendAnswers(5), "Отправить 5 ответов с доски");
  assert.equal(ru.sendAnswers(11), "Отправить 11 ответов с доски");
  assert.equal(ru.sendAnswers(21), "Отправить 21 ответ с доски");
  assert.equal(ru.held(1), "Ждёт твоей проверки: 1. Эта строка изменилась, пока ты писал.");
  assert.equal(ru.held(2), "Ждут твоей проверки: 2. Эти строки изменились, пока ты писал.");
  assert.equal(ru.held(5), "Ждут твоей проверки: 5. Эти строки изменились, пока ты писал.");
  assert.deepEqual([1, 3, 5].map(ru.sessionsWorking), ["работает 1 сессия", "работают 3 сессии", "работают 5 сессий"]);
  assert.match(en.ago(Date.now()), /just now/);
  assert.equal(ru.ago(Date.now()), "только что");
});

test("the mini app has the same words in both languages and english has no russian letters", () => {
  assert.deepEqual(shape(languages.en), shape(languages.ru));
  const dump = (value: object) => JSON.stringify(value, (_key, item) => (typeof item === "function" ? item.toString() : item));
  assert.doesNotMatch(dump(languages.en), /[А-Яа-яЁё]/);
  assert.match(dump(languages.en), /Nobody is waiting/);
  assert.match(dump(languages.ru), /Досок пока нет/);
});
