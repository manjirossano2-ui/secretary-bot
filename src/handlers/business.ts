        fromId ===
          OWNER_USER_ID
      ) {
        return;
      }

      const conn =
        connections.get(
          bizConnId,
        );

      if (
        conn &&
        !conn.canReply
      ) {
        console.warn(
          `Connection ${bizConnId} lacks can_reply; skipping chat ${chatId}.`,
        );

        return;
      }

      let text =
        msg.text;

      if (
        !text &&
        msg.voice
      ) {
        try {
          text =
            await transcribeVoice(
              ctx,
              msg.voice.file_id,
              msg.voice.mime_type,
            );

          console.log(
            `Transcribed voice in chat ${chatId}: "${text}"`,
          );

        } catch (err) {
          console.error(
            `Voice transcription failed for chat ${chatId}:`,
            err,
          );

          await notifyOwner(
            ctx,
            `⚠️ Couldn't transcribe a voice message in chat ${chatId}: ${
              err instanceof Error
                ? err.message
                : String(err)
            }`,
          );

          return;
        }
      }

      const finalText =
        text;

      if (!finalText) {
        return;
      }

      const key =
        sessionKey(
          bizConnId,
          chatId,
        );

      let state =
        pendingBatches.get(
          key,
        );

      if (!state) {
        state = {
          messages: [],
          timer: null,
          processing: false,
        };

        pendingBatches.set(
          key,
          state,
        );
      }

      state.messages.push({
        ctx,
        text: finalText,
        username:
          msg.from?.username,
      });

      console.log(
        `Queued message in chat ${chatId}. ` +
        `Pending messages: ${state.messages.length}`,
      );

      scheduleBatch(
        key,
      );
    },
  );


  /*
   * 3. Deleted business messages.
   */
  bot.on(
    "deleted_business_messages",
    (ctx) => {
      const del =
        ctx.update
          .deleted_business_messages;

      console.log(
        `Messages deleted in chat ${del.chat.id} ` +
        `(connection ${del.business_connection_id})`,
      ); 
    },
  );
}
