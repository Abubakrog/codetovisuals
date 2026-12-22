# Code to Visual

[![Watch the 60-second video](brag-output/brag.jpg)](brag-output/brag.mp4)

Write code on the right, watch it run step by step on the left. Python, JavaScript, TypeScript, Java, C++ and C.

## Run it

```
git clone https://github.com/Abubakrog/codetovisuals.git
cd codetovisuals
npm install
npm run dev      # http://localhost:5173
```

`npm run build` then `npm start` serves the production build. `PORT=5200` picks another port.

You need Node 22.18+, plus the tools for each language you want: Python 3, a JDK, and GCC with GDB for C and C++.

## Use it

- Pick a language and an example, or type your own code, then **Run**.
- Step with the arrow keys, Space to play, Down to step over a call. Click a line of code to jump to when it runs.
- **Data** draws trees, lists, graphs, arrays, grids, maps and sets. Click a node to inspect it, drag it to move it. **Calls** draws the call tree.
- Text your program reads goes in the **Input** tab.

## AI assistant

It sees your code, the current step, the variables and the output. It needs Claude credentials on the server:

```
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

A key can also go in `.env` (copy `.env.example`). Code and variables are sent to the Claude API only when you ask something.

## Limits

- Programs run on your computer with your permissions. There is no sandbox, so run only code you trust, and do not expose the server to a network.
- A run stops at 1,200 steps or 12 seconds (30 for C and C++).
- C and C++ step through GDB, so they are slower than the rest.
- In Java, a loop written entirely on one line shows as one step.

## Tests

`npm test` runs every example in every language, edge cases, and the server.
