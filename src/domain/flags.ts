interface FlagDefinition {
  /** What it is until someone changes it. Choose the safe value: it is also used if the flags can't be read. */
  readonly enabled: boolean
  /** The app needs to know it. Anyone can read these. */
  readonly sentToApp: boolean
  readonly description: string
}

/**
 * Every feature that can be turned on and off without deploying. To add one,
 * write it here and ask `flags.isOn('yourFlag')` where it matters.
 */
export const flagDefinitions = {
  emailVerification: {
    enabled: true,
    sentToApp: true,
    description:
      'Signing in needs a code sent by email. When off, whoever writes an email gets into its account, unless it was verified before.',
  },
  photos: {
    enabled: true,
    sentToApp: true,
    description: 'People can add photos to their memories. It is always off on a server without a photo storage (PHOTOS_BUCKET).',
  },
  mentionedDates: {
    enabled: true,
    sentToApp: true,
    description: 'The app sends the date that the words of a memory mention, so that asking about a day finds it. It creates no to-do and no reminder.',
  },
  suggestions: {
    enabled: false,
    sentToApp: true,
    description: 'After saving a memory, the app offers what can be done with it, such as creating a contact. The person always confirms it.',
  },
  series: {
    enabled: false,
    sentToApp: true,
    description: 'Something to do can repeat on some days of the week, until a day. The assistant and saving with the AI can create them too. While it is off no new ones are made, and those that exist go on.',
  },
  serverNotifications: {
    enabled: false,
    sentToApp: true,
    description: 'The server warns the phones of what is due in shared spaces. The personal reminders are always of the phone. It is always off on a server with PUSH=none.',
  },
  households: {
    enabled: false,
    sentToApp: true,
    description: 'People can create households, invite others and accept invitations. The app hides them while it is off, and nothing is deleted.',
  },
  companies: {
    enabled: false,
    sentToApp: true,
    description: 'People can create organizations, with their customers, products and orders. The app hides them while it is off, and nothing is deleted.',
  },
  documents: {
    enabled: false,
    sentToApp: true,
    description: 'People can add PDF and audio to their memories. It is always off on a server without a photo storage (PHOTOS_BUCKET).',
  },
  factReading: {
    enabled: false,
    sentToApp: true,
    description:
      'What a memory says is read in the background: loans with rules and, if the server has an AI (AI_PROVIDER_API_KEY), other data with it, also in its photos and documents. The text and the files are then sent to that AI. It is a proposal until a person confirms it.',
  },
  assistedSave: {
    enabled: false,
    sentToApp: true,
    description:
      'When someone saves a new memory, an AI reads it first and fills in what they left empty: person, place, thing, date and time, and whether it is something to do. The text is then sent to that AI. It is always off on a server without an AI (AI_PROVIDER_API_KEY).',
  },
  agent: {
    enabled: false,
    sentToApp: true,
    description: 'People can write to an assistant that answers and saves for them. What the rules understand costs nothing; the rest goes to an AI, if there is one.',
  },
  companySimulator: {
    enabled: false,
    sentToApp: true,
    description: 'Only to try it: in a company, someone writes as if they were a customer and the company sees what it would propose to answer. Nothing is sent to anyone. If the server has an AI, what is written goes to it. It needs `companies`.',
  },
  mcp: {
    enabled: false,
    sentToApp: false,
    description: 'An AI can use the tools of Recuerda through MCP, in /v1/mcp, with the session of a person. It is private: only for the agents of Recuerda and to try them.',
  },
} as const satisfies Record<string, FlagDefinition>

export type Flag = keyof typeof flagDefinitions
export type FlagValues = Record<Flag, boolean>

export const flagNames = Object.keys(flagDefinitions) as Flag[]

/** The environment variable that fixes a flag: FLAG_EMAIL_VERIFICATION for emailVerification. */
export const variableOf = (flag: Flag): string => `FLAG_${flag.replace(/[A-Z]/g, '_$&').toUpperCase()}`

export const isFlag = (name: string): name is Flag => Object.hasOwn(flagDefinitions, name)
