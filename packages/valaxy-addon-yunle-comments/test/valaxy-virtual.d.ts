declare module '#valaxy/blog/collections' {
  const collections: any[]
  export default collections
}

declare module '@localSearchIndex' {
  const localSearchIndex: Record<string, () => Promise<{ default: string }>>
  export default localSearchIndex
}
