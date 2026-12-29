import { DashboardLayout } from "@/components/DashboardLayout";
import { PushHealth } from "@/components/PushHealth";
import { PushHistory } from "@/components/PushHistory";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function PushDelivery({ portalRole = "admin" }: { portalRole?: "admin" | "supervisor" }) {
  return (
    <DashboardLayout role={portalRole}>
      <Card className="mx-auto max-w-4xl">
        <CardHeader>
          <CardTitle>Push delivery</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <PushHealth />
          <PushHistory team />
        </CardContent>
      </Card>
    </DashboardLayout>
  );
}
