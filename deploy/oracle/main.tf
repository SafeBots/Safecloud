terraform {
  required_version = ">= 1.5"
  required_providers {
    oci = { source = "oracle/oci", version = "~> 6.0" }
  }
}

provider "oci" {}

# --- Variables ---

variable "compartment_id" {
  type        = string
  description = "OCI compartment OCID"
}

variable "availability_domain" {
  type        = string
  description = "Availability domain name (e.g. Uocm:US-ASHBURN-AD-1)"
}

# OCI Always Free tier: VM.Standard.A1.Flex with up to 4 OCPUs and 24 GB RAM.
# That is an ARM (aarch64) instance — the Jet binary must be safecloud-jet-linux-arm64.
# For x86, use VM.Standard.E4.Flex (not free-tier eligible).
variable "shape" {
  type    = string
  default = "VM.Standard.E4.Flex"
}

variable "ocpus" {
  type    = number
  default = 1
}

variable "memory_gb" {
  type    = number
  default = 8
}

variable "storage_gb" {
  type    = number
  default = 100
  description = "Size of the block volume in GB. Always Free tier includes 200 GB total."
}

variable "ssh_public_key" {
  type        = string
  description = "SSH public key content for the opc user"
}

variable "domain" {
  type    = string
  default = ""
}

variable "safecloud_version" {
  type    = string
  default = "5.5.0"
}

variable "registrar_url" {
  type    = string
  default = ""
}

variable "registrar_key" {
  type    = string
  default = ""
}

# --- Image ---

data "oci_core_images" "ubuntu" {
  compartment_id           = var.compartment_id
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "24.04"
  shape                    = var.shape
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
}

# --- Network ---

resource "oci_core_vcn" "jet" {
  compartment_id = var.compartment_id
  display_name   = "safecloud-jet-vcn"
  cidr_blocks    = ["10.0.0.0/16"]
}

resource "oci_core_internet_gateway" "jet" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.jet.id
  display_name   = "safecloud-jet-igw"
}

resource "oci_core_route_table" "jet" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.jet.id
  display_name   = "safecloud-jet-rt"

  route_rules {
    destination       = "0.0.0.0/0"
    network_entity_id = oci_core_internet_gateway.jet.id
  }
}

resource "oci_core_security_list" "jet" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.jet.id
  display_name   = "safecloud-jet-sl"

  egress_security_rules {
    protocol    = "all"
    destination = "0.0.0.0/0"
  }

  dynamic "ingress_security_rules" {
    for_each = [22, 80, 443]
    content {
      protocol = "6" # TCP
      source   = "0.0.0.0/0"
      tcp_options {
        min = ingress_security_rules.value
        max = ingress_security_rules.value
      }
    }
  }
}

resource "oci_core_subnet" "jet" {
  compartment_id      = var.compartment_id
  vcn_id              = oci_core_vcn.jet.id
  cidr_block          = "10.0.1.0/24"
  display_name        = "safecloud-jet-subnet"
  route_table_id      = oci_core_route_table.jet.id
  security_list_ids   = [oci_core_security_list.jet.id]
  prohibit_public_ip_on_vnic = false
}

# --- Instance ---

resource "oci_core_instance" "jet" {
  compartment_id      = var.compartment_id
  availability_domain = var.availability_domain
  display_name        = "safecloud-jet"
  shape               = var.shape

  shape_config {
    ocpus         = var.ocpus
    memory_in_gbs = var.memory_gb
  }

  source_details {
    source_type = "image"
    source_id   = data.oci_core_images.ubuntu.images[0].id
    boot_volume_size_in_gbs = 50
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.jet.id
    assign_public_ip = true
  }

  metadata = {
    ssh_authorized_keys = var.ssh_public_key
    user_data = base64encode(templatefile("${path.module}/cloud-init.yml.tpl", {
      safecloud_version = var.safecloud_version
      domain            = var.domain
      registrar_url     = var.registrar_url
      registrar_key     = var.registrar_key
    }))
  }
}

# --- Block volume ---

resource "oci_core_volume" "data" {
  compartment_id      = var.compartment_id
  availability_domain = var.availability_domain
  display_name        = "safecloud-jet-data"
  size_in_gbs         = var.storage_gb
}

resource "oci_core_volume_attachment" "data" {
  attachment_type = "paravirtualized"
  instance_id     = oci_core_instance.jet.id
  volume_id       = oci_core_volume.data.id
  display_name    = "safecloud-jet-data-attach"
}

# --- Outputs ---

output "public_ip" {
  value = oci_core_instance.jet.public_ip
}

output "ssh" {
  value = "ssh opc@${oci_core_instance.jet.public_ip}"
}

output "jet_url" {
  value = var.domain != "" ? "https://${var.domain}" : "http://${oci_core_instance.jet.public_ip}:8080"
}
