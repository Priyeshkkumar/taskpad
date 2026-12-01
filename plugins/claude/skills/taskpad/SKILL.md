---
name: taskpad
description: Read and manage the user's to-do list in the Taskpad desktop app - add, complete, edit, delete tasks, change its theme, or show a message in its window. Use when the user mentions Taskpad, their to-do list or tasks on their computer, or runs this skill.
---
The tools come from the Taskpad desktop app running on the user's computer. They appear as **Taskpad** and their names may carry a prefix, so match on the end of the name (`list_tasks`, `add_task`, ...).

1. If you are unsure the app is running, or a tool is missing, call the tool ending in `get_app_status`. If it says `appRunning: false`, ask the user to open Taskpad and stop.
2. Work from ids, never guesses: call `list_tasks` before completing, editing or deleting, and match the user's words to a task's title. If two tasks match, ask which one.
3. Changes show up in the Taskpad window immediately, so keep your reply short: say what changed (e.g. "Added #4 *Buy milk* (high)").
4. Deleting is permanent. For `delete_task` and `clear_completed`, confirm first unless the user named the exact task or clearly asked to clear completed ones.
5. To show the user something in the app (a reminder, a summary), use `show_message`.

If a tool you need is not in the list, the user has switched it off. Say which one, and that they can turn it on in Taskpad's **MCP tools** panel or with `taskpad tools enable <name>`. Don't work around it with other tools.

If no Taskpad tools are available at all, the connector isn't installed or connected: Claude Desktop needs the Taskpad extension (`taskpad.mcpb`), ChatGPT needs the Taskpad plugin installed with `npm run install-chatgpt`.
