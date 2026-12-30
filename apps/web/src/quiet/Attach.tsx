// The images a person adds to a comment: chosen here, uploaded when the comment is sent.
import { useEffect, useRef, useState } from 'react'
import { Icon } from './ui.tsx'

/** The server's limits (`feedback/image-type.ts`), said before anything is uploaded. */
const MAX_IMAGES = 4
const MAX_BYTES = 2 * 1024 * 1024
const TYPES = ['image/png', 'image/jpeg', 'image/webp']

/** `files` with `added`, as far as the limits allow, and why the rest were left out. */
export function addImages(files: File[], added: File[]): { files: File[]; error: string | null } {
  let error: string | null = null
  const next = [...files]
  for (const file of added) {
    if (!TYPES.includes(file.type)) error = `${file.name} isn’t a PNG, JPEG or WebP image.`
    else if (file.size > MAX_BYTES) error = `${file.name} is larger than 2 MB.`
    else if (next.length >= MAX_IMAGES) error = `A comment can have at most ${MAX_IMAGES} images.`
    else next.push(file)
  }
  return { files: next, error }
}

/** The + button. */
export function AttachButton({ onAdd }: { onAdd: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button
        type="button"
        aria-label="Add an image"
        title="Add an image"
        onClick={() => input.current?.click()}
        className="flex size-control shrink-0 items-center justify-center rounded-button hover:bg-accent"
      >
        <Icon name="plus" />
      </button>
      <input
        ref={input}
        type="file"
        accept={TYPES.join(',')}
        multiple
        hidden
        data-testid="attach-input"
        onChange={(e) => {
          onAdd([...(e.target.files ?? [])])
          // So the same file can be added again after it was removed.
          e.target.value = ''
        }}
      />
    </>
  )
}

export function AttachedImages({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-2 p-0 px-1" aria-label="Images to send">
      {files.map((file, i) => (
        <li key={i} className="flex items-start">
          <Preview file={file} />
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            onClick={() => onRemove(i)}
            className="flex size-control shrink-0 items-center justify-center rounded-button hover:bg-accent"
          >
            <Icon name="close" />
          </button>
        </li>
      ))}
    </ul>
  )
}

function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  return <img src={url} alt={file.name} className="size-16 rounded-option border border-solid border-border object-cover" />
}
