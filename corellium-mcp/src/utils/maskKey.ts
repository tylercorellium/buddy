export const maskKey = (key: string) => (key ? `${key.slice(0, 4)}...${key.slice(-4)}` : '');
