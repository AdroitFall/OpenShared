import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Room, type RoomLimits } from "./room.js"
import { logger } from "./log.js"

const log = logger("persist")
const SPACE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export class RoomStore {
  private readonly dataDir: string
  private readonly limits: RoomLimits
  private readonly maxRooms: number
  private readonly rooms = new Map<string, Room>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly writes = new Map<string, Promise<void>>()

  constructor(options: { dataDir: string; limits: RoomLimits; maxRooms: number }) {
    this.dataDir = options.dataDir
    this.limits = options.limits
    this.maxRooms = options.maxRooms
  }

  async init(): Promise<void> {
    await mkdir(join(this.dataDir, "rooms"), { recursive: true })
    let files: string[] = []
    try {
      files = await readdir(join(this.dataDir, "rooms"))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    for (const file of files) {
      if (!file.endsWith(".json")) continue
      try {
        const text = await readFile(join(this.dataDir, "rooms", file), "utf8")
        const room = Room.fromJSON(JSON.parse(text), this.limits)
        if (!SPACE_RE.test(room.space)) continue
        this.rooms.set(room.space, room)
      } catch (error) {
        log.warn(`Could not load ${file}:`, error instanceof Error ? error.message : error)
      }
    }
    log.info(`loaded ${this.rooms.size} room(s) from ${join(this.dataDir, "rooms")}`)
  }

  get(space: string): Room | undefined {
    return this.rooms.get(space)
  }

  getOrCreate(space: string): Room {
    if (!SPACE_RE.test(space)) throw new Error(`Invalid room name "${space}".`)
    const existing = this.rooms.get(space)
    if (existing) return existing
    if (this.rooms.size >= this.maxRooms) {
      throw new Error(`Room limit reached (${this.maxRooms}).`)
    }
    const room = new Room(space, this.limits)
    this.rooms.set(space, room)
    this.schedule(room)
    return room
  }

  all(): Room[] {
    return [...this.rooms.values()]
  }

  schedule(room: Room): void {
    const timer = this.timers.get(room.space)
    if (timer) clearTimeout(timer)
    this.timers.set(
      room.space,
      setTimeout(() => {
        this.timers.delete(room.space)
        void this.queueWrite(room)
      }, 300),
    )
  }

  async flush(): Promise<void> {
    for (const [space, timer] of this.timers) {
      clearTimeout(timer)
      this.timers.delete(space)
      const room = this.rooms.get(space)
      if (room) await this.queueWrite(room)
    }
    await Promise.all(this.writes.values())
  }

  private async queueWrite(room: Room): Promise<void> {
    const previous = this.writes.get(room.space) ?? Promise.resolve()
    const next = previous
      .then(() => this.write(room))
      .catch((error) => log.error(`Could not save room ${room.space}:`, error))
    this.writes.set(room.space, next)
    await next
  }

  private async write(room: Room): Promise<void> {
    const file = join(this.dataDir, "rooms", `${room.space}.json`)
    await atomicWrite(file, JSON.stringify(room.toJSON(), null, 2))
  }
}

async function atomicWrite(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  await writeFile(tmp, text, { encoding: "utf8", mode: 0o600 })
  try {
    await rename(tmp, file)
  } catch {
    await rm(file, { force: true })
    await rename(tmp, file)
  }
}
