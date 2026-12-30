import {
  NetworkAuthority,
  NetworkClient,
  type NetworkConnection,
  type NetworkProtocol,
  NetworkReplica,
  type NetworkSchema,
  NetworkServer,
} from '@codexo/exojs/network';

declare const schema: NetworkSchema<{ isOpen: boolean }, 'toggle'>;
declare const protocol: NetworkProtocol<number, number>;
declare const wire: NetworkConnection;
const objects = new NetworkAuthority(schema, { epoch: 1, decide: (_peer, object) => ({ isOpen: !object.state.isOpen }) });
const replica = new NetworkReplica(schema);
new NetworkServer(protocol, { replication: objects });
new NetworkClient(wire, protocol, { replication: replica });
const id = objects.spawn({ isOpen: true });
replica.request(id, 'toggle');
// @ts-expect-error No direct client writes.
replica.set(id, { isOpen: false });
// @ts-expect-error State is not an intent.
replica.request(id, { isOpen: true });
// @ts-expect-error Boolean door field.
objects.set(id, { isOpen: 'yes' });
// @ts-expect-error Read-only view.
replica.get(id)!.state.isOpen = true;
// @ts-expect-error A client mirror cannot authorize server actions.
new NetworkServer(protocol, { replication: replica });
