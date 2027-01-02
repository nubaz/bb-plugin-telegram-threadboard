# Telegram Threadboard

A plugin for [bb](https://getbb.app) that gives every thread a board. The agent keeps it current line by line, and you answer on it. With a Telegram bot of your own you can do the same from your phone.

![A thread with its board beside it](screenshots/thread.png)

## Install

```sh
bb plugin install git:https://github.com/nubaz/bb-plugin-telegram-threadboard.git
```

Start a new thread. Its board is a tab in the panel on the right of the thread. All work is on the page Boards, in the bar on the left.

The agent learns the rules of the board when its session begins. A thread that was already running when you installed the plugin gets no board by itself.

## The board

| Section | What stands there |
| --- | --- |
| Needs you | Questions only you can decide, with ready answers where there are any |
| Now | What is running at this moment |
| Done | Results |
| Found | Faults and surprises |
| Next | What comes later |

A line is one sentence. Open it for the details. Lines that changed since you last looked are marked as new, except those under Now, which change all the time.

Write on any number of lines and press Send: the agent gets all answers in one message.

Boards are Markdown files. Agents change them with `bb threadboard`; see `bb threadboard --help`.

### What was before

A line that has changed shows its history: every earlier wording, section and answer. The page Boards searches the lines of all boards, earlier and removed ones too, and counts open questions and what was done in the last seven days. The mini app has the same. Lines under Done show the time of their last change. Agents use `bb threadboard history`, `find` and `counts`.

This lives in `history.db`, an SQLite file beside the boards. It begins on the day this version is installed. What is removed from a board stays in it, also a key that somebody wrote there by mistake: then delete the file. The boards do not need it, and a new one is made with the next change.

A line that a thread writes on the board of another thread says who wrote it.

### All work on one page

The page Boards shows every thread you lead as a small card in one of four columns: waiting for me, running, up next, done. A card moves by itself. An open question puts it into the first column; work or a line under Now, into the second; a line under Next, into the third.

The cards are grouped the way your sidebar is, by section, or by project. The names above the columns show one group alone. "All sessions" adds the threads that other threads started. A click on a card opens its board in a window where you can answer, move the thread into another section, or go to the chat. A right click opens bb's own menu of the thread, and a card can be dragged into another section. While the page is open the sidebar is folded, so that the cards have the whole width.

With a model in the setting "Model that sorts new threads", a new thread goes into the section it fits after its first answer. The plugin asks Claude Code on the machine of bb, once per thread, with the names of your sections and some of their threads, and the name and board headlines of the new one. It leaves pinned threads alone, and a thread that fits nowhere stays where it is.

The look of the cards follows [Agent Kanban](https://github.com/anipers/bb-plugin-agent-kanban) by anipers (MIT).

## Telegram

1. Open [@BotFather](https://t.me/BotFather) in Telegram, send `/newbot` and copy the token. Use a bot that nothing else uses.
2. Paste the token into the setting "Bot token" of Threadboard.
3. Run `bb threadboard link` and open the link it prints. It works once, for an hour, and ties the bot to your Telegram account. Nobody else can use the bot after that. Run it in a terminal of your own: inside a thread the command refuses, and `bb threadboard unlink` tells the account that loses the bot.

The bot now sends you:

- permission requests, with Yes and No
- questions from agents and from the boards

Nothing else is sent. When an agent changes a question, its message changes in place. What is new on the boards is marked in the mini app.

### What a Yes covers

A Yes allows exactly the request you were shown, once. If the bot had to hide a part of it, such as something that looks like a key, or if the request has a field the bot does not know, the message has no Yes and you answer in bb. That includes most file edits, because bb names the file without its new content.

Your own words to a permission need a second press before they count, unless they are a plain yes or no. The setting "Words mean yes" changes that: then your words allow the request and reach the agent as a remark. Words that begin with a refusal still refuse, and words with something like a "no" anywhere in them still need the second press. The bot knows the common ways to refuse, not all of them: with the setting on, a refusal it does not recognise allows the request. Leave it off if that worries you.

A remark does not hold the request back. The agent gets your words first, but it may run what you allowed before it reads them. If something has to happen first, answer No and say so.

### What this does not protect

The bot is a way to answer, not a wall around your agents. Any program that runs as you on the bb server can use the `bb` command, and with it answer permission requests or link another account. Limit what an agent may run in bb itself.

### Mini app

The mini app shows the boards inside Telegram. It listens on `127.0.0.1` of your bb server, port 18944, and Telegram needs a public https address that leads there. A Tailscale Funnel or a Cloudflare Tunnel will do. Put the address into the setting "Address of the mini app".

New thread, at the top of the list of boards, begins one from the phone: write or dictate what to do, attach files, and choose the project, the agent, the model and how hard it thinks. The list of projects also makes a new one: give it a name, and the plugin makes a folder with this name on the machine of bb and a project on it. A folder that is there already is taken as it is. At first the form shows what bb would take by itself. The new thread gets a board at once, also when boards for new threads are off.

A small clock shows the time in UTC, because agents write their times in it; the board in bb has it too.

A new message can carry files, up to ten of 35 MB each: press the paper clip, paste a picture with Ctrl+V, or drop the files on the message.

Each card carries a sign for its agent: ⚡️ working, 🔥 idle with a warm prompt cache, ⏳ about to expire, ❄️ expired, 🌱 clean context. All but ⚡️ need the plugin Prompt Cache Timer with the method `cacheState`, which its published version does not have yet. Without it the card shows no sign while the agent is idle.

Its page Limits shows how full the limits of your subscriptions are and how long until they reset, as bb itself reports them. When another machine in bb is signed in with an account of its own, that account has its own card with the name of the machine. The e-mail addresses of the accounts are not sent.

![The mini app: all boards, and one board with a question](screenshots/phone.png)

Every request is checked against Telegram's signature and your linked account.

## Settings

| Setting | Default | |
| --- | --- | --- |
| Language | English | English or Russian, for pages and messages |
| Your name | empty | What agents call you |
| Folder | the plugin's own | Where the boards are kept |
| Folder for new projects | `projects` in your home folder | Where the mini app makes the folder of a new project |
| Names of agents | as bb names them | Own names in the mini app, to tell accounts apart: `codex = Codex · work; claude-code = Claude · home` |
| A board for every new thread | on | Child and hidden threads never get one by themselves |
| Model that sorts new threads | off | Such as claude-haiku-5-5; uses the subscription of Claude Code |
| Bot token | empty | Turns the Telegram half on |
| Address of the mini app | empty | Public https address |
| Port of the mini app | 18944 | On 127.0.0.1. 0 turns it off |
| Address of bb | empty | Adds buttons that open the thread in bb |
| Words mean yes | off | See above |

The settings page explains the rest: two waiting times, a reminder for agents that end a message with a question, and a port for programs outside bb.

## What leaves your machine

Without a bot token and a model that sorts, nothing. The sorting sends names of threads and headlines of boards to Anthropic through Claude Code. With a bot token, the text of requests, questions, answers and board headlines goes through Telegram. Voice messages go to the transcription service you set up in bb.

## Development

```sh
npm install
npx tsc --noEmit
npm test
```

The tests of the mini app need Google Chrome.

## License

MIT
