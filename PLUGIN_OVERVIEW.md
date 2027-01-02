When several agents work at once, their long replies are hard to keep up with. Threadboard gives each thread one page, and its agent keeps that page current. You read the page and answer on it, in bb or from Telegram.

## What you get

- A board in every new thread, with five sections: needs you, now, done, found, next. Each line is one sentence with the result in it. The details open on a tap.
- Marks on the lines that changed since you last looked. The running work under "now" never counts as new.
- Answers on the lines themselves. Write on as many as you like, then send them to the agent as one message.
- A page with all work as small cards in four columns, grouped by the sections of your sidebar or by project. A click opens the board of a card in a window where you can answer.
- The history of every line, a search over all boards, and a count of open questions and finished work.

## On your phone, if you want it

Connect a Telegram bot of your own, and permission requests and questions from your agents arrive there. A permission gets a Yes button only when the bot can show the whole request. If part of it is hidden or unknown, you answer in bb.

With a public https address you also get a Telegram mini app with the same boards.

## How it works

The plugin tells each new agent session how to keep its board, and the agent changes single lines with the `bb threadboard` command. Boards are Markdown files on your bb server. The rules for the agent and its commands use some tokens of your provider in every thread that has a board.

## Requirements

- The boards need nothing besides bb.
- The bot needs a Telegram account and a bot token from BotFather, which is free. The text of requests and questions then passes through Telegram.
- The mini app needs an https address that leads to a port on your bb server, for example through a tunnel.
- Voice answers use the transcription service set up in bb.

The interface is in English and Russian.
