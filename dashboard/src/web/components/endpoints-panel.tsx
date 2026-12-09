import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import type { Contact, Endpoint } from "../../shared/types.ts";

import { DeviceBadge } from "./status-badge.tsx";

function describeContact(contact: Contact): string {
    const parts = [contact.status];
    if (contact.roundTripMs != null) {
        parts.push(`${contact.roundTripMs} ms`);
    }
    if (contact.userAgent != null) {
        parts.push(contact.userAgent);
    }
    return parts.join(" / ");
}

export function EndpointsPanel({ endpoints, contacts }: { endpoints: Endpoint[]; contacts: Contact[] }) {
    const contactsByEndpoint = Map.groupBy(contacts, (contact) => contact.endpoint);
    return (
        <Card>
            <CardHeader>
                <CardTitle>エンドポイント</CardTitle>
            </CardHeader>
            <CardContent>
                {endpoints.length === 0 ? (
                    <p className="text-muted-foreground">エンドポイントがありません</p>
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>名前</TableHead>
                                <TableHead>状態</TableHead>
                                <TableHead>通話数</TableHead>
                                <TableHead>連絡先</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {endpoints.map((endpoint) => {
                                const endpointContacts = contactsByEndpoint.get(endpoint.name) ?? [];
                                return (
                                    <TableRow key={endpoint.name}>
                                        <TableCell>{endpoint.name}</TableCell>
                                        <TableCell>
                                            <DeviceBadge state={endpoint.deviceState} />
                                        </TableCell>
                                        <TableCell className="tabular-nums">{endpoint.activeChannels}</TableCell>
                                        <TableCell className="whitespace-normal">
                                            {endpointContacts.length === 0 ? (
                                                <span className="text-muted-foreground">-</span>
                                            ) : (
                                                endpointContacts.map((contact) => (
                                                    <div key={contact.uri} className="py-1">
                                                        <div className="break-all">{contact.uri}</div>
                                                        <div className="text-muted-foreground text-xs">
                                                            {describeContact(contact)}
                                                        </div>
                                                    </div>
                                                ))
                                            )}
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                )}
            </CardContent>
        </Card>
    );
}
