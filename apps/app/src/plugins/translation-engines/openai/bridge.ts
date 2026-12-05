import { bridge } from '@packages/electron-bridger'
import { reportProviderError } from '@/features/session-errors/report'
import { electronModuleName, ENGINE_ID } from './shared.ts'
import OpenAI from 'openai'

bridge.register([
  [
    electronModuleName,
    () => ({
      async translate({
        text,
        from,
        to,
        prompt,
        model,
        credentials: { apiKey },
      }: any) {
        try {
          const openai = new OpenAI({
            apiKey,
          })
          const response = await openai.chat.completions.create({
            model: model || 'gpt-5.2',
            messages: [
              {
                role: 'system',
                content: [
                  `You are a translator. Translate all user input into ${to}.`,
                  from && `The source language is ${from}.`,
                  prompt &&
                    `Here are extra instructions from the user: ${prompt}`,
                ]
                  .filter(Boolean)
                  .join(' '),
              },
              { role: 'user', content: text },
            ],
          })

          return response.choices[0].message.content?.trim() || text
        } catch (e) {
          reportProviderError(e, 'translation', ENGINE_ID, { apiKey })
          return text
        }
      },
    }),
  ],
])
