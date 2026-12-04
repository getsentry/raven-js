import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';

// Not wrapped with `wrapMcpServerWithSentry`: the `mcpServer` integration auto-instruments the constructor.
const server = new McpServer({ name: 'Echo', version: '1.0.0' });

server.registerTool('fails', {}, async () => {
  throw new Error('Tool failed');
});

async function run() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  await client.callTool({ name: 'fails', arguments: {} });

  await client.close();
  await server.close();
}

run();
