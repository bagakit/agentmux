import Capacitor

final class AgentMuxBridgeViewController: CAPBridgeViewController {
    private let workfaceFile = AgentMuxWorkfaceFilePlugin()
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(workfaceFile)
    }
    deinit { workfaceFile.closeBridge() }
}
