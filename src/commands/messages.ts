import { defineCommand } from "citty";

import { editMessageCommand } from "./messages/edit";
import { deleteMessagesCommand } from "./messages/delete";
import { forwardMessagesCommand } from "./messages/forward";
import { getMessageCommand } from "./messages/get";
import { listMessagesCommand } from "./messages/list";
import { pinMessageCommand, unpinMessageCommand } from "./messages/pin";
import { readMessagesCommand } from "./messages/read";
import { searchMessagesCommand } from "./messages/search";
import { unreadMessagesCommand } from "./messages/unread";
import { waitMessagesCommand, watchMessagesCommand } from "./messages/wait";

/**
 * Messages subcommand group
 */
export const messagesCommand = defineCommand({
  meta: {
    name: "messages",
    description:
      "Read chat history, search cached messages, wait for new ones, list unread ones, mark them read, edit, delete, forward and pin messages",
  },
  subCommands: {
    list: listMessagesCommand,
    get: getMessageCommand,
    search: searchMessagesCommand,
    wait: waitMessagesCommand,
    watch: watchMessagesCommand,
    unread: unreadMessagesCommand,
    read: readMessagesCommand,
    edit: editMessageCommand,
    delete: deleteMessagesCommand,
    forward: forwardMessagesCommand,
    pin: pinMessageCommand,
    unpin: unpinMessageCommand,
  },
});

export {
  editMessageCommand,
  deleteMessagesCommand,
  forwardMessagesCommand,
  getMessageCommand,
  listMessagesCommand,
  pinMessageCommand,
  readMessagesCommand,
  searchMessagesCommand,
  unpinMessageCommand,
  unreadMessagesCommand,
  waitMessagesCommand,
  watchMessagesCommand,
};
